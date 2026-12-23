const { expect } = require('chai')
const sinon = require('sinon')
const { createAccount, decode } = require('@nats-io/jwt')

const NatsPeerService = require('../../../src/services/nats-peer-service')
const NatsCaService = require('../../../src/services/nats-ca-service')
const SecretService = require('../../../src/services/secret-service')
const FogManager = require('../../../src/data/managers/iofog-manager')
const NatsAccountManager = require('../../../src/data/managers/nats-account-manager')
const NatsInstanceManager = require('../../../src/data/managers/nats-instance-manager')
const databaseProvider = require('../../../src/data/providers/database-factory')
const K8sClient = require('../../../src/utils/k8s-client')
const Errors = require('../../../src/helpers/errors')

const { PEER_STATE, peerIdForServerName } = NatsPeerService

describe('NATS peer service', () => {
  def('sandbox', () => sinon.createSandbox())
  let previousControlPlane
  let connection
  let cluster

  // A fake cluster: `peers` maps a member name to whether it runs, `leader` is a name or null.
  function reply (name) {
    const members = [...cluster.peers.entries()]
      .filter(([member]) => cluster.leader ? member !== cluster.leader : true)
      .map(([member, online]) => ({ name: member, offline: !online, peer: peerIdForServerName(member) }))
    const meta = { leader: cluster.leader || undefined, cluster_size: cluster.peers.size, replicas: members }
    if (cluster.joining === name) {
      const itself = { name, peer: peerIdForServerName(name) }
      return { server: { name }, data: { meta_cluster: { cluster_size: 2, replicas: [itself] } } }
    }
    return { server: { name }, data: cluster.standalone ? {} : { meta_cluster: meta } }
  }

  function createConnection () {
    return {
      requestMany: sinon.stub().callsFake(async (subject, payload) => {
        const running = cluster.running || [...cluster.peers.entries()].filter(([, online]) => online).map(([name]) => name)
        if (subject === '$JS.API.META.RESCUE') {
          cluster.rescuedTo = JSON.parse(payload).quorum_needed
          cluster.leader = running[0]
          return []
        }
        return running.map((name) => ({ json: () => reply(name) }))
      }),
      request: sinon.stub().callsFake(async (subject, payload) => {
        const { peer } = JSON.parse(payload)
        const answer = cluster.answers && cluster.answers.shift()
        if (answer) {
          return { json: () => answer }
        }
        const success = cluster.peers.delete(peer)
        return { json: () => success ? { success } : { error: { err_code: 10044, description: 'server is not a member of the cluster' } } }
      }),
      close: sinon.stub().resolves()
    }
  }

  function stubServers (servers) {
    NatsInstanceManager.findAll.resolves(servers)
  }

  const hub = { isHub: true, isLeaf: false, host: 'hub.example.com', serverPort: 4222, iofogUuid: null }
  const agent = (name) => ({ isHub: false, isLeaf: false, host: `${name}.example.com`, serverPort: 4222, iofogUuid: name })

  beforeEach(() => {
    previousControlPlane = process.env.CONTROL_PLANE
    process.env.CONTROL_PLANE = 'kubernetes'
    $sandbox.stub(databaseProvider, 'sequelize').value({
      transaction: (options, callback) => (callback || options)({}),
      getDialect: () => 'sqlite'
    })
    $sandbox.stub(NatsAccountManager, 'findOne').resolves({ seedSecretName: 'sys-seed' })
    $sandbox.stub(NatsInstanceManager, 'findAll').resolves([hub])
    $sandbox.stub(FogManager, 'findOne').callsFake(async ({ uuid }) => ({ uuid, name: uuid }))
    $sandbox.stub(NatsCaService, 'getClientCa').resolves('CA-PEM')
    const seed = new TextDecoder().decode(createAccount().getSeed())
    $sandbox.stub(SecretService, 'getSecretEndpoint').resolves({ data: { seed } })
    $sandbox.stub(K8sClient, 'getStatefulSet').resolves({ spec: { replicas: 3 } })
    cluster = { leader: 'nats-0', peers: new Map([['nats-0', true], ['nats-1', true], ['nats-2', true], ['nats-3', false]]) }
    connection = createConnection()
    $sandbox.stub(NatsPeerService, '_connect').resolves(connection)
  })

  afterEach(() => {
    if (previousControlPlane === undefined) {
      delete process.env.CONTROL_PLANE
    } else {
      process.env.CONTROL_PLANE = previousControlPlane
    }
    $sandbox.restore()
  })

  it('derives the same peer ID as nats-server', () => {
    expect(peerIdForServerName('n0')).to.equal('6DVFpukC')
    expect(peerIdForServerName('n1')).to.equal('fjFyEjc1')
  })

  describe('removeHubPeers()', () => {
    it('removes an offline peer and reports names that are not members', async () => {
      const result = await NatsPeerService.removeHubPeers({ servers: ['nats-3', 'nats-4'] })

      expect(result).to.eql({ removed: ['nats-3'], notMembers: ['nats-4'] })
      expect([...cluster.peers.keys()]).to.eql(['nats-0', 'nats-1', 'nats-2'])
      expect(connection.close).to.have.been.calledOnce
    })

    it('connects over TLS with a user that expires and can only manage peers', async () => {
      await NatsPeerService.removeHubPeers({ servers: ['nats-3'] })

      const options = NatsPeerService._connect.firstCall.args[0]
      expect(options.servers).to.match(/^tls:\/\/nats\./)
      expect(options.tls).to.eql({ ca: 'CA-PEM' })
      const claims = decode(options.authenticator('nonce').jwt)
      expect(claims.exp - claims.iat).to.be.within(290, 310)
      expect(claims.nats.pub.allow).to.eql(['$SYS.REQ.SERVER.PING.JSZ', '$JS.API.SERVER.REMOVE', '$JS.API.META.RESCUE'])
      expect(claims.nats.sub.allow).to.eql(['_INBOX.>'])
    })

    for (const servers of [[], [''], ['nats-3', 'nats-3']]) {
      it(`rejects ${JSON.stringify(servers)}`, () => {
        return expect(NatsPeerService.removeHubPeers({ servers })).to.be.rejectedWith(Errors.ValidationError)
      })
    }

    for (const controlPlane of ['kubernetes', 'remote']) {
      it(`removes the server of a deleted agent on a ${controlPlane} control plane`, async () => {
        process.env.CONTROL_PLANE = controlPlane
        stubServers([controlPlane === 'remote' ? { ...agent('hub-agent'), isHub: true } : hub, agent('edge-1')])
        cluster.peers.set('edge-1', true)
        cluster.peers.set('old-agent', false)

        const result = await NatsPeerService.removeHubPeers({ servers: ['old-agent'] })

        expect(result).to.eql({ removed: ['old-agent'], notMembers: [] })
        expect(K8sClient.getStatefulSet).to.not.have.been.called
      })
    }

    it('refuses every name when the hub is neither an agent nor on this Kubernetes cluster', async () => {
      process.env.CONTROL_PLANE = 'remote'
      await expect(NatsPeerService.removeHubPeers({ servers: ['nats-3'] })).to.be.rejectedWith(Errors.ConflictError, /not an agent/)
      expect(NatsPeerService._connect).to.not.have.been.called
    })

    it('refuses an agent that runs a server, also while it is offline', async () => {
      stubServers([hub, agent('edge-1')])
      cluster.peers.set('edge-1', false)
      cluster.peers.set('old-agent', false)

      await expect(NatsPeerService.removeHubPeers({ servers: ['old-agent', 'edge-1'] })).to.be.rejectedWith(Errors.ConflictError, /edge-1/)

      expect(cluster.peers.has('old-agent')).to.equal(true)
    })

    it('does not report a deleted agent as gone while the last server runs without a cluster', () => {
      cluster = { standalone: true, running: ['nats-0'], peers: new Map() }
      return expect(NatsPeerService.removeHubPeers({ servers: ['old-agent'] })).to.be.rejectedWith(Errors.ConflictError, /without a cluster/)
    })

    it('refuses a pod within the replica count and removes nothing', async () => {
      await expect(NatsPeerService.removeHubPeers({ servers: ['nats-3', 'nats-2'] })).to.be.rejectedWith(Errors.ConflictError, /nats-2/)
      expect(NatsPeerService._connect).to.not.have.been.called
    })

    it('refuses when the StatefulSet does not exist', () => {
      K8sClient.getStatefulSet.resolves(null)
      return expect(NatsPeerService.removeHubPeers({ servers: ['nats-3'] })).to.be.rejectedWith(Errors.ConflictError)
    })

    it('refuses a peer that is still online and removes nothing', async () => {
      cluster.peers.set('nats-4', true)
      await expect(NatsPeerService.removeHubPeers({ servers: ['nats-3', 'nats-4'] })).to.be.rejectedWith(Errors.ConflictError, /nats-4/)
      expect(connection.request).to.not.have.been.called
    })

    it('refuses the name of an agent that runs a server', () => {
      stubServers([hub, agent('nats-3')])
      return expect(NatsPeerService.removeHubPeers({ servers: ['nats-3'] })).to.be.rejectedWith(Errors.ConflictError, /agent/)
    })

    it('fails as unavailable without a leader and never lowers the quorum', async () => {
      cluster.leader = null
      await expect(NatsPeerService.removeHubPeers({ servers: ['nats-3'] })).to.be.rejectedWith(Errors.ServiceUnavailableError)
      expect(cluster.rescuedTo).to.equal(undefined)
    })

    it('fails as unavailable when no server can be reached', () => {
      NatsPeerService._connect.rejects(new Error('ECONNREFUSED'))
      return expect(NatsPeerService.removeHubPeers({ servers: ['nats-3'] })).to.be.rejectedWith(Errors.ServiceUnavailableError, /ECONNREFUSED/)
    })
  })

  describe('removeAgentPeer()', () => {
    beforeEach(() => {
      cluster = { leader: 'nats-0', peers: new Map([['nats-0', true], ['edge-1', true], ['edge-2', false]]) }
    })

    it('removes a peer that is offline', async () => {
      expect(await NatsPeerService.removeAgentPeer('edge-2')).to.equal(PEER_STATE.GONE)
      expect(cluster.peers.has('edge-2')).to.equal(false)
    })

    it('removes a peer that still runs, and asks to check it again', async () => {
      cluster.running = ['nats-0', 'edge-1']
      expect(await NatsPeerService.removeAgentPeer('edge-1')).to.equal(PEER_STATE.RUNNING)
      expect(cluster.peers.has('edge-1')).to.equal(false)
    })

    it('leaves the peer alone when the agent runs a server again', async () => {
      stubServers([hub, agent('edge-2')])
      expect(await NatsPeerService.removeAgentPeer('edge-2')).to.equal(PEER_STATE.OBSOLETE)
      expect(NatsPeerService._connect).to.not.have.been.called
    })

    it('uses TLS only for servers that require it', async () => {
      stubServers([hub, agent('edge-1'), agent('system-1')])
      FogManager.findOne.callsFake(async ({ uuid }) => ({ uuid, name: uuid, isSystem: uuid === 'system-1' }))
      NatsPeerService._connect.rejects(new Error('ECONNREFUSED'))
      await expect(NatsPeerService.removeAgentPeer('edge-2')).to.be.rejectedWith(Errors.ServiceUnavailableError)

      const options = NatsPeerService._connect.args.map(([args]) => args)
      const optionsFor = (host) => options.find(({ servers }) => servers.includes(host))
      expect(optionsFor('hub.example.com')).to.deep.include({ servers: 'tls://hub.example.com:4222', tls: { ca: 'CA-PEM' } })
      expect(optionsFor('system-1')).to.deep.include({ servers: 'tls://system-1.example.com:4222', tls: { ca: 'CA-PEM' } })
      expect(optionsFor('edge-1').servers).to.equal('nats://edge-1.example.com:4222')
      expect(optionsFor('edge-1')).to.not.have.property('tls')
    })

    it('has nothing to do when no server is left', async () => {
      stubServers([])
      expect(await NatsPeerService.removeAgentPeer('edge-2')).to.equal(PEER_STATE.OBSOLETE)
    })

    it('keeps the removal open while the last server runs without a cluster', async () => {
      cluster = { standalone: true, running: ['nats-0'], peers: new Map() }
      expect(await NatsPeerService.removeAgentPeer('edge-2')).to.equal(PEER_STATE.UNCLUSTERED)
      expect(connection.request).to.not.have.been.called
    })

    it('keeps the peer of a hub pod with the same name', async () => {
      expect(await NatsPeerService.removeAgentPeer('nats-1')).to.equal(PEER_STATE.OBSOLETE)
      expect(NatsPeerService._connect).to.not.have.been.called
    })

    it('tries again while another member change runs', async () => {
      $sandbox.stub(global, 'setTimeout').callsFake((callback) => setImmediate(callback))
      cluster.answers = [{ error: { err_code: 10202, description: 'cluster member change is in progress' } }]
      expect(await NatsPeerService.removeAgentPeer('edge-2')).to.equal(PEER_STATE.GONE)
      expect(connection.request).to.have.been.calledTwice
    })

    describe('when the deleted agents took the majority away', () => {
      beforeEach(() => {
        cluster = { leader: null, peers: new Map([['hub', true], ['edge-1', true], ['edge-2', false], ['edge-3', false]]) }
      })

      it('lowers the quorum for the servers that stay, then removes the peer', async () => {
        expect(await NatsPeerService.removeAgentPeer('edge-2', ['edge-2', 'edge-3'])).to.equal(PEER_STATE.GONE)
        expect(cluster.rescuedTo).to.equal(2)
        expect(cluster.peers.has('edge-2')).to.equal(false)
      })

      it('does not lower the quorum while a peer that was not deleted is offline', async () => {
        await expect(NatsPeerService.removeAgentPeer('edge-2', ['edge-2'])).to.be.rejectedWith(Errors.ServiceUnavailableError)
        expect(cluster.rescuedTo).to.equal(undefined)
        expect(connection.request).to.not.have.been.called
      })

      it('ignores a server that started while there was no leader', async () => {
        cluster.running = ['hub', 'edge-1', 'edge-4']
        cluster.joining = 'edge-4'
        expect(await NatsPeerService.removeAgentPeer('edge-2', ['edge-2', 'edge-3'])).to.equal(PEER_STATE.GONE)
        expect(cluster.rescuedTo).to.equal(2)
      })

      it('does not count an offline hub pod that has the name of a deleted agent', async () => {
        cluster.peers = new Map([['nats-0', true], ['nats-1', false], ['edge-2', false]])
        await expect(NatsPeerService.removeAgentPeer('edge-2', ['edge-2', 'nats-1'])).to.be.rejectedWith(Errors.ServiceUnavailableError)
        expect(cluster.rescuedTo).to.equal(undefined)
      })

      it('does not count a deleted agent that runs a server again', async () => {
        stubServers([hub, agent('edge-3')])
        await expect(NatsPeerService.removeAgentPeer('edge-2', ['edge-2', 'edge-3'])).to.be.rejectedWith(Errors.ServiceUnavailableError)
        expect(cluster.rescuedTo).to.equal(undefined)
      })
    })
  })
})
