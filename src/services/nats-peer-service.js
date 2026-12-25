const crypto = require('crypto')
const { connect, jwtAuthenticator } = require('@nats-io/transport-node')
const { createUser, encodeUser, fromSeed } = require('@nats-io/jwt')
const Errors = require('../helpers/errors')
const Validator = require('../schemas')
const FogManager = require('../data/managers/iofog-manager')
const NatsAccountManager = require('../data/managers/nats-account-manager')
const NatsInstanceManager = require('../data/managers/nats-instance-manager')
const NatsCaService = require('./nats-ca-service')
const SecretService = require('./secret-service')
const K8sClient = require('../utils/k8s-client')
const { buildHubHostList, hubPodOrdinal, isKubernetesControlPlane } = require('../helpers/nats-hub-endpoint')
const { requiresClientTls } = require('../helpers/nats-client-tls')
const { runInTransaction, PRIORITY_BACKGROUND } = require('../helpers/transaction-runner')
const logger = require('../logger')

const HUB_STATEFUL_SET = 'nats'
const DEFAULT_SERVER_PORT = 4222
const CONNECT_TIMEOUT_MS = 5000
const REQUEST_TIMEOUT_MS = 5000
const USER_LIFETIME_SECONDS = 300
const LEADER_WAIT_ATTEMPTS = 15
const REMOVE_ATTEMPTS = 5
const RETRY_DELAY_MS = 1000

const JSZ_SUBJECT = '$SYS.REQ.SERVER.PING.JSZ'
const REMOVE_SUBJECT = '$JS.API.SERVER.REMOVE'
const RESCUE_SUBJECT = '$JS.API.META.RESCUE'
const ERR_NOT_A_MEMBER = 10044
const ERR_MEMBER_CHANGE_IN_PROGRESS = 10202

const PEER_ID_LENGTH = 8
const PEER_ID_DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * The JetStream peer ID that nats-server derives from a server name. After a full restart
 * the cluster may know an offline peer only by this ID, so peers are matched by ID.
 */
function peerIdForServerName (serverName) {
  const hash = crypto.createHash('sha256').update(serverName).digest()
  return Array.from(hash.subarray(0, PEER_ID_LENGTH), (byte) => PEER_ID_DIGITS[byte % PEER_ID_DIGITS.length]).join('')
}

/**
 * Reads what is needed to reach the cluster. `serverNames` are the agents that run a NATS
 * server now. `hasForeignHub` is true when a hub is registered that is not an agent, so the names of
 * its servers are not in `serverNames`. Returns null when there is no system account or no server left.
 */
async function _loadClusterAccess (transaction) {
  const systemAccount = await NatsAccountManager.findOne({ isSystem: true }, transaction)
  if (!systemAccount) {
    return null
  }
  const servers = await NatsInstanceManager.findAll({ isLeaf: false }, transaction) || []
  if (servers.length === 0) {
    return null
  }

  const serverNames = new Set()
  const endpoints = []
  for (const server of [...servers].sort((a, b) => Number(b.isHub) - Number(a.isHub))) {
    let isSystem = false
    if (server.iofogUuid) {
      const fog = await FogManager.findOne({ uuid: server.iofogUuid }, transaction)
      if (fog) {
        serverNames.add(fog.name)
        isSystem = fog.isSystem
      }
    }
    const port = server.serverPort || DEFAULT_SERVER_PORT
    const hosts = server.isHub ? buildHubHostList(server) : [server.host].filter(Boolean)
    const tls = requiresClientTls({ isHub: server.isHub, isSystem })
    endpoints.push(...hosts.map((host) => ({ servers: `${tls ? 'tls' : 'nats'}://${host}:${port}`, tls })))
  }

  const secret = await SecretService.getSecretEndpoint(systemAccount.seedSecretName, transaction)
  return {
    serverNames,
    hasForeignHub: servers.some((server) => server.isHub && !server.iofogUuid),
    endpoints,
    ca: await NatsCaService.getClientCa(transaction),
    systemAccountSeed: secret.data.seed
  }
}

function _readClusterAccess () {
  return runInTransaction(_loadClusterAccess, { priority: PRIORITY_BACKGROUND, label: 'nats-peer-access' })
}

/** A system account user for one connection. It expires after minutes and is never stored. */
async function _createShortLivedAuthenticator (systemAccountSeed) {
  const user = createUser()
  const jwt = await encodeUser('controller-peer-removal', user, fromSeed(new TextEncoder().encode(systemAccountSeed)), {
    allowed_connection_types: ['STANDARD'],
    pub: { allow: [JSZ_SUBJECT, REMOVE_SUBJECT, RESCUE_SUBJECT] },
    sub: { allow: ['_INBOX.>'] }
  }, { exp: Math.floor(Date.now() / 1000) + USER_LIFETIME_SECONDS })
  return jwtAuthenticator(jwt, user.getSeed())
}

async function _withClusterConnection (access, callback) {
  const authenticator = await _createShortLivedAuthenticator(access.systemAccountSeed)
  let lastError = null
  let connection = null
  for (const { servers, tls } of access.endpoints) {
    try {
      connection = await module.exports._connect({
        servers,
        authenticator,
        ...(tls ? { tls: { ca: access.ca } } : {}),
        reconnect: false,
        timeout: CONNECT_TIMEOUT_MS,
        name: 'controller-peer-removal'
      })
      break
    } catch (error) {
      lastError = error
    }
  }
  if (!connection) {
    throw new Errors.ServiceUnavailableError('NATS_UNREACHABLE', `No NATS server could be reached: ${lastError ? lastError.message : 'no address known'}`)
  }
  try {
    return await callback(connection)
  } finally {
    await connection.close()
  }
}

async function _requestAll (connection, subject, payload) {
  const replies = []
  const messages = await connection.requestMany(subject, JSON.stringify(payload), { strategy: 'stall', stall: 750, maxWait: REQUEST_TIMEOUT_MS })
  for await (const message of messages) {
    replies.push(message.json())
  }
  return replies
}

/**
 * The JetStream cluster as its servers see it now.
 * `clustered` is false when the servers run without a cluster, `peers` maps a peer ID to
 * whether that peer is offline, and is null when no leader answered.
 */
async function _readCluster (connection) {
  const replies = await _requestAll(connection, JSZ_SUBJECT, {})
  if (replies.length === 0) {
    throw new Errors.ServiceUnavailableError('NATS_UNREACHABLE', 'No NATS server answered')
  }
  const answering = new Set(replies.map((reply) => peerIdForServerName(reply.server.name)))
  const metas = replies.filter((reply) => reply.data && reply.data.meta_cluster)
  const leaderReply = metas.find((reply) => reply.data.meta_cluster.leader === reply.server.name)
  let peers = null
  if (leaderReply) {
    peers = new Map((leaderReply.data.meta_cluster.replicas || []).map((peer) => [peer.peer, !!peer.offline]))
    peers.set(peerIdForServerName(leaderReply.server.name), false)
  }
  return { clustered: metas.length > 0, answering, metas, peers }
}

/** Asks the leader to remove one peer. Returns false when it was not a member. */
async function _removePeer (connection, serverName) {
  for (let attempt = 1; ; attempt++) {
    let reply
    try {
      const message = await connection.request(
        REMOVE_SUBJECT,
        JSON.stringify({ peer: serverName, peer_id: peerIdForServerName(serverName) }),
        { timeout: REQUEST_TIMEOUT_MS }
      )
      reply = message.json()
    } catch (error) {
      throw new Errors.ServiceUnavailableError('NATS_NO_LEADER', `The NATS cluster did not confirm the removal of ${serverName}: ${error.message}`)
    }
    if (reply.success) {
      return true
    }
    const code = reply.error && reply.error.err_code
    if (code === ERR_NOT_A_MEMBER) {
      return false
    }
    if (code !== ERR_MEMBER_CHANGE_IN_PROGRESS || attempt === REMOVE_ATTEMPTS) {
      throw new Errors.ServiceUnavailableError('NATS_PEER_REMOVAL_FAILED', `The NATS cluster refused to remove ${serverName}: ${reply.error ? reply.error.description : 'unknown error'}`)
    }
    await delay(RETRY_DELAY_MS)
  }
}

async function _checkHubScaledBelow (servers) {
  const statefulSet = await K8sClient.getStatefulSet(HUB_STATEFUL_SET, { ignoreNotFound: true })
  if (!statefulSet) {
    throw new Errors.ConflictError(`StatefulSet ${HUB_STATEFUL_SET} not found, so its replica count can't be checked`)
  }
  const replicas = statefulSet.spec && statefulSet.spec.replicas != null ? statefulSet.spec.replicas : 1
  const active = servers.filter((name) => hubPodOrdinal(name) < replicas)
  if (active.length > 0) {
    throw new Errors.ConflictError(`Still part of the NATS hub with ${replicas} replicas: ${active.join(', ')}`)
  }
}

/**
 * Removes servers that are gone for good from the JetStream cluster: hub pods after a scale-down,
 * and servers of agents that were deleted before Controller removed them itself. All names are
 * checked before the first removal. Repeating a call is safe.
 */
async function removeHubPeers (body) {
  await Validator.validate(body, Validator.schemas.natsHubPeersRemove)
  const { servers } = body
  const hubPods = isKubernetesControlPlane() ? servers.filter((name) => hubPodOrdinal(name) !== null) : []
  if (hubPods.length > 0) {
    await _checkHubScaledBelow(hubPods)
  }

  const access = await _readClusterAccess()
  if (!access) {
    throw new Errors.ServiceUnavailableError('NATS_UNREACHABLE', 'No NATS hub is registered')
  }
  if (access.hasForeignHub && !isKubernetesControlPlane()) {
    throw new Errors.ConflictError("The NATS hub is not an agent of this Controller, so its servers can't be told from removed ones")
  }
  const agentNames = servers.filter((name) => access.serverNames.has(name))
  if (agentNames.length > 0) {
    throw new Errors.ConflictError(`An agent runs a NATS server under this name: ${agentNames.join(', ')}`)
  }

  return _withClusterConnection(access, async (connection) => {
    const cluster = await _readCluster(connection)
    if (!cluster.clustered && hubPods.length < servers.length) {
      // The last server keeps the old members on disk and counts them again in its next cluster.
      throw new Errors.ConflictError('The last NATS server runs without a cluster. Repeat the call when a second server has joined')
    }
    if (cluster.clustered && !cluster.peers) {
      throw new Errors.ServiceUnavailableError('NATS_NO_LEADER', 'The NATS cluster has no JetStream leader')
    }
    const peers = cluster.peers || new Map()
    const online = servers.filter((name) => {
      const id = peerIdForServerName(name)
      return cluster.answering.has(id) || peers.get(id) === false
    })
    if (online.length > 0) {
      throw new Errors.ConflictError(`Still online: ${online.join(', ')}`)
    }

    const result = { removed: [], notMembers: [] }
    for (const name of servers) {
      const removed = peers.has(peerIdForServerName(name)) && await _removePeer(connection, name)
      result[removed ? 'removed' : 'notMembers'].push(name)
    }
    if (result.removed.length > 0) {
      logger.info(`Removed JetStream peers: ${result.removed.join(', ')}`)
    }
    return result
  })
}

/**
 * Lets the servers that are left elect a leader when removed agents took the majority away.
 * Only safe when nobody can come back with a different view, so it runs only when every
 * member that does not answer is one of `removedNames`. Returns true when it was applied.
 */
async function _restoreLeader (connection, cluster, removedNames) {
  // A server that started without a leader knows only itself. It is not a member yet.
  const complete = cluster.metas.filter(({ data }) => (data.meta_cluster.replicas || []).length === data.meta_cluster.cluster_size)
  const members = new Set(complete.flatMap(({ data }) => data.meta_cluster.replicas.map((peer) => peer.peer)))
  const removedIds = new Set(removedNames.map(peerIdForServerName))
  const staying = [...members].filter((id) => !removedIds.has(id))
  const answering = new Set(complete.map((reply) => peerIdForServerName(reply.server.name)))
  if (staying.length === 0 || !staying.every((id) => answering.has(id))) {
    return false
  }

  const quorum = Math.floor(staying.length / 2) + 1
  logger.warn(`The NATS cluster has no JetStream leader and ${members.size - staying.length} of its ${members.size} members are deleted agents. Lowering the quorum to ${quorum} so the other ${staying.length} can elect one.`)
  await _requestAll(connection, RESCUE_SUBJECT, { quorum_needed: quorum })
  return true
}

async function _waitForLeader (connection) {
  for (let attempt = 0; attempt < LEADER_WAIT_ATTEMPTS; attempt++) {
    const cluster = await _readCluster(connection)
    if (cluster.peers) {
      return cluster
    }
    await delay(RETRY_DELAY_MS)
  }
  throw new Errors.ServiceUnavailableError('NATS_NO_LEADER', 'The NATS cluster did not elect a JetStream leader')
}

/** The names that belong to running hub pods, which share the name space with agents. */
async function _hubPodNames (names) {
  if (!isKubernetesControlPlane() || names.every((name) => hubPodOrdinal(name) === null)) {
    return []
  }
  const statefulSet = await K8sClient.getStatefulSet(HUB_STATEFUL_SET, { ignoreNotFound: true })
  if (!statefulSet) {
    return []
  }
  const replicas = statefulSet.spec && statefulSet.spec.replicas != null ? statefulSet.spec.replicas : 1
  return names.filter((name) => hubPodOrdinal(name) !== null && hubPodOrdinal(name) < replicas)
}

/** What removeAgentPeer found. Only OBSOLETE means that there is nothing left to watch. */
const PEER_STATE = {
  // The agent runs a server again, a hub pod has the name, or no server is left.
  OBSOLETE: 'obsolete',
  // Not a member. It can still join again if its agent comes back online with the old server.
  GONE: 'gone',
  // Its server still answers, so it can join again until its agent stops it.
  RUNNING: 'running',
  // The last server runs without a cluster, but keeps the old members on disk for the next one.
  UNCLUSTERED: 'unclustered'
}

/**
 * Removes the peer of an agent that no longer runs a NATS server.
 * @param {string} serverName - the agent name, which is its NATS server name
 * @param {Array<string>} removedNames - all agents whose server was removed, this one included
 * @returns {Promise<string>} one of PEER_STATE
 */
async function removeAgentPeer (serverName, removedNames = [serverName]) {
  const access = await _readClusterAccess()
  if (!access || access.serverNames.has(serverName)) {
    return PEER_STATE.OBSOLETE
  }
  const hubPods = await _hubPodNames(removedNames)
  if (hubPods.includes(serverName)) {
    logger.warn(`Kept JetStream peer ${serverName}: a NATS hub pod uses the same name`)
    return PEER_STATE.OBSOLETE
  }

  return _withClusterConnection(access, async (connection) => {
    const id = peerIdForServerName(serverName)
    let cluster = await _readCluster(connection)
    if (!cluster.clustered) {
      return PEER_STATE.UNCLUSTERED
    }
    if (!cluster.peers) {
      const gone = removedNames.filter((name) => !access.serverNames.has(name) && !hubPods.includes(name))
      if (!(await _restoreLeader(connection, cluster, gone))) {
        throw new Errors.ServiceUnavailableError('NATS_NO_LEADER', 'The NATS cluster has no JetStream leader')
      }
      cluster = await _waitForLeader(connection)
    }
    // Removed even while it still runs: later, its loss could cost the cluster its majority.
    if (cluster.peers.has(id) && await _removePeer(connection, serverName)) {
      logger.info(`Removed JetStream peer of agent ${serverName}`)
    }
    return cluster.answering.has(id) ? PEER_STATE.RUNNING : PEER_STATE.GONE
  })
}

module.exports = {
  PEER_STATE,
  peerIdForServerName,
  removeHubPeers,
  removeAgentPeer,
  _connect: connect
}
