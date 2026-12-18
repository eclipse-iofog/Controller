const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const AppHelper = require('../helpers/app-helper')
const { isTest } = AppHelper
const Errors = require('../helpers/errors')
const ErrorMessages = require('../helpers/error-messages')
const ConfigMapManager = require('../data/managers/config-map-manager')
const ConfigMapService = require('./config-map-service')
const VolumeMappingManager = require('../data/managers/volume-mapping-manager')
const MicroserviceManager = require('../data/managers/microservice-manager')
const MicroserviceCapAddManager = require('../data/managers/microservice-cap-add-manager')
const MicroserviceEnvManager = require('../data/managers/microservice-env-manager')
const MicroserviceHealthCheckManager = require('../data/managers/microservice-healthcheck-manager')
const MicroserviceStatusManager = require('../data/managers/microservice-status-manager')
const MicroserviceExecStatusManager = require('../data/managers/microservice-exec-status-manager')
const MicroservicePortManager = require('../data/managers/microservice-port-manager')
const VolumeMountService = require('./volume-mount-service')
const CatalogService = require('./catalog-service')
const CertificateService = require('./certificate-service')
const SecretService = require('./secret-service')
const NatsInstanceManager = require('../data/managers/nats-instance-manager')
const NatsConnectionManager = require('../data/managers/nats-connection-manager')
const NatsAccountManager = require('../data/managers/nats-account-manager')
const NatsOperatorManager = require('../data/managers/nats-operator-manager')
const NatsReconcileTaskManager = require('../data/managers/nats-reconcile-task-manager')
const ReconcileOutboxManager = require('../data/managers/reconcile-outbox-manager')
const NatsUserManager = require('../data/managers/nats-user-manager')
const ApplicationManager = require('../data/managers/application-manager')
const NatsAccountRuleManager = require('../data/managers/nats-account-rule-manager')
const NatsUserRuleManager = require('../data/managers/nats-user-rule-manager')
const NatsAuthService = require('./nats-auth-service')
const NatsSystemRules = require('../config/nats-system-rules')
const ChangeTrackingService = require('./change-tracking-service')
const MicroservicesService = require('./microservices-service')
const FogManager = require('../data/managers/iofog-manager')
const config = require('../config')
const Constants = require('../helpers/constants')
const { ensureSystemApplication, getSystemMicroserviceName, slugifyName } = require('../helpers/system-naming')
const TransactionDecorator = require('../decorators/transaction-decorator')
const { isSequelizeTransaction } = require('../helpers/sequelize-transaction')
const {
  runInTransaction,
  PRIORITY_INTERACTIVE,
  PRIORITY_BACKGROUND,
  getActiveTransaction
} = require('../helpers/transaction-runner')
const {
  buildNatsServerCertificateHostList,
  buildNatsMqttCertificateHostList
} = require('../helpers/cert-dns-sans')
const logger = require('../logger')
const K8sClient = require('../utils/k8s-client')
const { Op } = require('sequelize')

const NATS_SITE_CA = Constants.NATS_SITE_CA
const DEFAULT_NATS_LOCAL_CA = Constants.DEFAULT_NATS_LOCAL_CA
const NATS_CONFIG_DIR = '/etc/nats/config'
const NATS_JWT_DIR = '/home/runner/nats/jwt'
const NATS_JWT_MOUNT_DIR = '/tmp/nats/jwt'
const NATS_CERTS_DIR = '/etc/nats/certs'
const NATS_CREDS_DIR = '/etc/nats/creds'

const DEFAULT_SERVER_PORT = 4222
const DEFAULT_CLUSTER_PORT = 6222
const DEFAULT_LEAF_PORT = 7422
const DEFAULT_MQTT_PORT = 8883
const DEFAULT_HTTP_PORT = 8222
let natsReconcileRunning = false
let natsReconcilePending = false
let natsReconcileScheduled = false

const _fogToken = (fog) => slugifyName((fog && fog.name) || (fog && fog.uuid) || 'fog')
const natsLocalMQTTCertName = (fog) => `nats-mqtt-server-${_fogToken(fog)}`
const natsServerCertName = (fog) => `nats-server-${_fogToken(fog)}`
const natsServerConfigMap = (fog) => `nats-server-conf-${_fogToken(fog)}`
const natsLeafConfigMap = (fog) => `nats-leaf-conf-${_fogToken(fog)}`
const natsConfigMapName = (fog) => `nats-server-conf-${_fogToken(fog)}`
const NATS_CONFIG_KEY = 'server.conf'
const natsLeafCredsConfigMap = (fog) => `nats-leaf-creds-${_fogToken(fog)}`
const natsJwtBundleConfigMap = (fog) => `nats-jwt-bundle-${_fogToken(fog)}`
const natsJwtDirMount = (fog) => `nats-jwt-dir-${_fogToken(fog)}`
const natsJetstreamKeySecretName = (fog) => `nats-jetstream-key-${_fogToken(fog)}`
const K8S_NATS_SERVER_CONFIG_MAP = 'iofog-nats-config'
const K8S_NATS_JWT_BUNDLE_CONFIG_MAP = 'iofog-nats-jwt-bundle'

async function _getSysUserCredsSecretNameForFog (fog, isHub, transaction) {
  const systemAccount = await NatsAccountManager.findOne({ isSystem: true }, transaction)
  if (!systemAccount) return null
  const sysUserName = NatsAuthService.sysUserNameForServer(isHub, fog)
  const user = await NatsUserManager.findOne({ accountId: systemAccount.id, name: sysUserName }, transaction)
  return user ? user.credsSecretName : null
}

function _isKubernetesControlPlane () {
  const controlPlane = process.env.CONTROL_PLANE || config.get('app.ControlPlane')
  return controlPlane && String(controlPlane).toLowerCase() === 'kubernetes'
}

const JETSTREAM_SIZE_PATTERN = /^(\d+)\s*(m|mb|g|gb|t|tb)?$/i
const DEFAULT_JS_STORAGE_SIZE = '10g'
const DEFAULT_JS_MEMORY_STORE_SIZE = '1g'

function _normalizeJetstreamSize (value, defaultValue) {
  if (value === undefined || value === null || String(value).trim() === '') {
    return defaultValue
  }
  const s = String(value).trim()
  const match = s.match(JETSTREAM_SIZE_PATTERN)
  if (!match) {
    throw new Errors.ValidationError(`Invalid JetStream size: ${value}. Use a number with optional unit: m, mb, g, gb, t, tb (case-insensitive).`)
  }
  const num = match[1]
  const unit = (match[2] || 'g').toLowerCase()
  return `${num}${unit}`
}

const readTemplate = (fileName) => {
  const filePath = path.join(__dirname, '..', 'templates', 'nats', fileName)
  return fs.readFileSync(filePath, 'utf8')
}

const renderTemplate = (template, variables) => {
  return Object.entries(variables).reduce((output, [key, value]) => {
    if (value === undefined || value === null) {
      return output
    }
    return output.split(`$${key}`).join(String(value))
  }, template)
}

/**
 * Escapes double quotes in s for use inside a double-quoted NATS config value.
 * Caller must wrap the result in quotes in the template (e.g. key: "$JETSTREAM_KEY")
 * so values that look like numbers (e.g. base64) or contain special chars parse as strings.
 */
function _escapeConfString (s) {
  if (s == null) return ''
  return String(s).replace(/"/g, '\\"')
}

/**
 * Deterministic hash of ConfigMap-style data object (key-order independent).
 * Used to skip ConfigMap update when content is unchanged.
 */
function _configMapDataHash (data) {
  if (data == null || typeof data !== 'object') {
    return crypto.createHash('sha256').update(String(data)).digest('hex')
  }
  const sortedKeys = Object.keys(data).sort()
  const canonical = JSON.stringify(sortedKeys.map(k => ({ k, v: data[k] })))
  return crypto.createHash('sha256').update(canonical).digest('hex')
}

async function _updateConfigMapIfChanged (name, data, existing, transaction) {
  const existingHash = _configMapDataHash(existing.data)
  const newHash = _configMapDataHash(data)
  if (existingHash === newHash) {
    return false
  }
  await ConfigMapService.updateConfigMapEndpoint(name, { data, immutable: false }, transaction)
  return true
}

async function _ensureConfigMap (name, data, transaction) {
  const existing = await ConfigMapManager.getConfigMap(name, transaction)
  if (existing) {
    return _updateConfigMapIfChanged(name, data, existing, transaction)
  }
  try {
    await ConfigMapService.createConfigMapEndpoint({ name, data, immutable: false, useVault: true }, transaction)
    return true
  } catch (error) {
    if (error.name !== 'ConflictError') {
      throw error
    }
    const createdConcurrently = await ConfigMapManager.getConfigMap(name, transaction)
    if (!createdConcurrently) {
      throw error
    }
    return _updateConfigMapIfChanged(name, data, createdConcurrently, transaction)
  }
}

async function _noteLeafConfigMapChange (fog, changed, transaction) {
  if (!changed || !fog || !fog.uuid) {
    return
  }
  await ChangeTrackingService.update(fog.uuid, ChangeTrackingService.events.microserviceList, transaction)
}

async function _ensureVolumeMount (name, opts, transaction) {
  try {
    await VolumeMountService.getVolumeMountEndpoint(name, transaction)
  } catch (err) {
    if (err.name !== 'NotFoundError') {
      throw err
    }
    await VolumeMountService.createVolumeMountEndpoint({ name, ...opts }, transaction)
  }
}

async function _ensureVolumeMapping (microserviceUuid, hostDestination, containerDestination, accessMode, type, transaction) {
  const existing = await VolumeMappingManager.findOne({
    microserviceUuid,
    hostDestination,
    containerDestination,
    type
  }, transaction)
  if (!existing) {
    await VolumeMappingManager.create({
      microserviceUuid,
      hostDestination,
      containerDestination,
      accessMode,
      type
    }, transaction)
    return true
  }
  return false
}

async function _replaceMicroserviceEnv (microserviceUuid, env, transaction) {
  await MicroserviceEnvManager.delete({ microserviceUuid }, transaction)
  for (const entry of env) {
    await MicroserviceEnvManager.create({
      microserviceUuid,
      key: entry.key,
      value: entry.value,
      valueFromSecret: entry.valueFromSecret,
      valueFromConfigMap: entry.valueFromConfigMap
    }, transaction)
  }
}

function _normalizePortSet (ports) {
  const set = new Set([].concat(ports).map(p => Number(p)).filter(p => !Number.isNaN(p)))
  return [...set].sort((a, b) => a - b)
}

async function _ensureNatsPorts (microserviceUuid, ports, transaction, iofogUuid) {
  const desired = _normalizePortSet(ports)
  const existing = await MicroservicePortManager.findAll({ microserviceUuid }, transaction)
  const current = _normalizePortSet((existing || []).map(p => p.portInternal != null ? p.portInternal : p.portExternal))
  const same = desired.length === current.length && desired.every((p, i) => p === current[i])
  if (same) {
    return
  }
  for (const port of existing) {
    await MicroservicePortManager.delete({ id: port.id }, transaction)
  }
  for (const port of desired) {
    await MicroservicePortManager.create({
      microserviceUuid,
      portInternal: port,
      portExternal: port
    }, transaction)
  }
  if (iofogUuid) {
    await ChangeTrackingService.update(iofogUuid, ChangeTrackingService.events.microserviceList, transaction)
  }
}

async function _ensureNatsCertificates (fog, transaction) {
  async function ensureCA (name, subject) {
    try {
      await CertificateService.getCAEndpoint(name, transaction)
    } catch (err) {
      if (err.name !== 'NotFoundError') {
        throw err
      }
      await CertificateService.createCAEndpoint({
        name,
        subject,
        expiration: 60,
        type: 'self-signed'
      }, transaction)
    }
  }

  async function ensureCert (name, subject, hosts, caName) {
    try {
      await CertificateService.getCertificateEndpoint(name, transaction)
    } catch (err) {
      if (err.name !== 'NotFoundError') {
        throw err
      }
      await CertificateService.createCertificateEndpoint({
        name,
        subject,
        hosts: hosts.join(','),
        ca: {
          type: 'direct',
          secretName: caName
        },
        expiration: 60
      }, transaction)
    }
  }

  await ensureCA(NATS_SITE_CA, NATS_SITE_CA)
  await ensureCA(DEFAULT_NATS_LOCAL_CA, DEFAULT_NATS_LOCAL_CA)

  const serverHosts = buildNatsServerCertificateHostList(fog)
  const mqttHosts = buildNatsMqttCertificateHostList(fog)
  const serverCertName = natsServerCertName(fog)
  const mqttCertName = natsLocalMQTTCertName(fog)

  await ensureCert(serverCertName, serverCertName, serverHosts, NATS_SITE_CA)
  await ensureCert(mqttCertName, mqttCertName, mqttHosts, DEFAULT_NATS_LOCAL_CA)

  return {
    serverCertName,
    mqttCertName
  }
}

/**
 * Add the active account delete claims to a resolver bundle under
 * `<account public key>.delete-claim`. Every bundle gets every active claim: a
 * server that never held the account only records a tombstone for it.
 */
async function _appendDeleteClaims (jwtBundle, transaction) {
  const deleteClaims = await NatsAuthService.listActiveDeleteClaims(transaction)
  for (const deleteClaim of deleteClaims || []) {
    jwtBundle[NatsAuthService.deleteClaimBundleKey(deleteClaim.accountPublicKey)] = deleteClaim.claim
  }
  return jwtBundle
}

function _accountKeysLeavingBundle (previousData, nextBundle) {
  if (!previousData || typeof previousData !== 'object') {
    return []
  }
  const next = nextBundle || {}
  return Object.keys(previousData)
    .filter((key) => key.endsWith('.jwt') && !(key in next))
    .map((key) => key.slice(0, -'.jwt'.length))
}

/**
 * Write a resolver bundle ConfigMap. Account keys that leave the bundle and that no
 * account row holds any more get a delete claim first, so servers can drop them.
 */
async function _ensureJwtBundleConfigMap (name, jwtBundle, transaction) {
  const existing = await ConfigMapManager.getConfigMap(name, transaction)
  const leaving = _accountKeysLeavingBundle(existing && existing.data, jwtBundle)
  if (leaving.length > 0) {
    const created = await NatsAuthService.ensureDeleteClaimsForAccountKeys(leaving, transaction)
    for (const deleteClaim of created || []) {
      jwtBundle[NatsAuthService.deleteClaimBundleKey(deleteClaim.accountPublicKey)] = deleteClaim.claim
    }
    if (created && created.length > 0) {
      await NatsAuthService.enqueueNatsReconcileOutbox({ reason: 'auth-mutation' }, transaction)
    }
  }
  return _ensureConfigMap(name, jwtBundle, transaction)
}

async function _buildJwtBundle (fog, forLeaf = false, transaction) {
  const jwtBundle = {}
  if (forLeaf) {
    const leafSystemAccount = await NatsAuthService.ensureLeafSystemAccount(fog, transaction)
    jwtBundle[`${leafSystemAccount.publicKey}.jwt`] = leafSystemAccount.jwt
    const appIds = await _getLeafAppIds(fog, transaction)
    for (const appId of appIds) {
      const account = await NatsAuthService.ensureAccountForApplication(appId, transaction)
      jwtBundle[`${account.publicKey}.jwt`] = account.jwt
    }
  } else {
    await NatsAuthService.ensureSystemAccount(transaction)
    const systemAccount = await NatsAccountManager.findOne({ isSystem: true }, transaction)
    if (systemAccount) {
      jwtBundle[`${systemAccount.publicKey}.jwt`] = systemAccount.jwt
    }
    const microservices = await MicroserviceManager.findAll({ iofogUuid: fog.uuid }, transaction)
    const appIds = [...new Set(microservices.map(ms => ms.applicationId).filter(Boolean))]
    for (const appId of appIds) {
      const app = await ApplicationManager.findOne({ id: appId }, transaction)
      if (!app || !app.natsAccess) continue
      const account = await NatsAuthService.ensureAccountForApplication(appId, transaction)
      jwtBundle[`${account.publicKey}.jwt`] = account.jwt
    }
  }
  return _appendDeleteClaims(jwtBundle, transaction)
}

async function _buildHubJwtBundle (transaction) {
  const jwtBundle = {}
  await NatsAuthService.ensureSystemAccount(transaction)
  const systemAccount = await NatsAccountManager.findOne({ isSystem: true }, transaction)
  if (systemAccount) {
    jwtBundle[`${systemAccount.publicKey}.jwt`] = systemAccount.jwt
  }
  const applicationsWithNats = await ApplicationManager.findAll({ natsAccess: true }, transaction)
  for (const app of applicationsWithNats || []) {
    const account = await NatsAccountManager.findOne({ applicationId: app.id }, transaction)
    if (account) {
      jwtBundle[`${account.publicKey}.jwt`] = account.jwt
    }
  }
  if (config.getBoolean('nats.enabled', false)) {
    const relayAccount = await NatsAccountManager.findOne({
      name: NatsAuthService.CONTROLLER_NATS_ACCOUNT_NAME,
      applicationId: null,
      isSystem: false,
      isLeafSystem: false
    }, transaction)
    if (relayAccount) {
      jwtBundle[`${relayAccount.publicKey}.jwt`] = relayAccount.jwt
    }
  }
  return _appendDeleteClaims(jwtBundle, transaction)
}

async function _localLeafAppIds (fog, transaction) {
  const microservices = await MicroserviceManager.findAll({ iofogUuid: fog.uuid }, transaction)
  const appIds = [...new Set(microservices.map(ms => ms.applicationId).filter(Boolean))]
  const nonSystemAppIds = []
  for (const appId of appIds) {
    const app = await ApplicationManager.findOne({ id: appId }, transaction)
    if (app && !app.isSystem && app.natsAccess) {
      nonSystemAppIds.push(appId)
    }
  }
  return nonSystemAppIds
}

/**
 * Applications this leaf bridges: non-system applications with NATS access and a
 * microservice on this agent, plus those same applications on every leaf that
 * dials this one, walked to the bottom of the chain. A repeated agent stops the
 * walk. Leaf system accounts are not application accounts and are not included.
 */
async function _getLeafAppIds (fog, transaction) {
  const seenFogs = new Set()
  const seenApps = new Set()
  const out = []

  async function walk (currentFog) {
    if (!currentFog || !currentFog.uuid || seenFogs.has(currentFog.uuid)) {
      return
    }
    seenFogs.add(currentFog.uuid)
    const localAppIds = await _localLeafAppIds(currentFog, transaction)
    for (const appId of localAppIds) {
      if (seenApps.has(appId)) {
        continue
      }
      seenApps.add(appId)
      out.push(appId)
    }
    const instance = await NatsInstanceManager.findByFog(currentFog.uuid, transaction)
    if (!instance || !instance.isLeaf || instance.id == null) {
      return
    }
    const inbound = await NatsConnectionManager.findAllWithNats({ destNats: instance.id }, transaction) || []
    for (const connection of inbound) {
      const source = connection && connection.source
      if (!source || !source.isLeaf || !source.iofogUuid) {
        continue
      }
      await walk({ uuid: source.iofogUuid })
    }
  }

  await walk(fog)
  return out
}

/**
 * Build resolver files for one agent. A leaf includes downstream applications.
 * Account tokens prefer the accounts already loaded for this pass.
 * @param {object} fog
 * @param {boolean} forLeaf
 * @param {{ applicationsWithNatsById: Map, accountByAppId: Map, systemAccount: object|null, microservicesByFog: Map }} maps
 * @param {object} transaction
 */
async function _buildJwtBundleFromMaps (fog, forLeaf, maps, transaction) {
  const { applicationsWithNatsById, accountByAppId, systemAccount, microservicesByFog } = maps
  const jwtBundle = {}
  const fogMicroservices = microservicesByFog.get(fog.uuid) || []
  const appIds = [...new Set(fogMicroservices.map(ms => ms.applicationId).filter(Boolean))]

  if (forLeaf) {
    const leafSystemAccount = await NatsAuthService.ensureLeafSystemAccount(fog, transaction)
    jwtBundle[`${leafSystemAccount.publicKey}.jwt`] = leafSystemAccount.jwt
    const bridgedAppIds = await _getLeafAppIds(fog, transaction)
    for (const appId of bridgedAppIds) {
      let account = accountByAppId.get(appId)
      if (!account) {
        account = await NatsAuthService.ensureAccountForApplication(appId, transaction)
        if (account) {
          accountByAppId.set(appId, account)
        }
      }
      if (!account) continue
      jwtBundle[`${account.publicKey}.jwt`] = account.jwt
    }
  } else {
    await NatsAuthService.ensureSystemAccount(transaction)
    const sysAccount = systemAccount || await NatsAccountManager.findOne({ isSystem: true }, transaction)
    if (sysAccount) {
      jwtBundle[`${sysAccount.publicKey}.jwt`] = sysAccount.jwt
    }
    for (const appId of appIds) {
      const app = applicationsWithNatsById.get(appId)
      if (!app || !app.natsAccess) continue
      let account = accountByAppId.get(appId)
      if (!account) {
        account = await NatsAuthService.ensureAccountForApplication(appId, transaction)
      }
      jwtBundle[`${account.publicKey}.jwt`] = account.jwt
    }
  }
  return _appendDeleteClaims(jwtBundle, transaction)
}

async function _buildLeafCredsConfigMap (fog, natsInstance, transaction) {
  const upstreamConnections = await NatsConnectionManager.findAllWithNats(
    { sourceNats: natsInstance.id },
    transaction
  )
  if (!upstreamConnections || upstreamConnections.length === 0) {
    await NatsAuthService.revokeStaleLeafUsersForFog(fog, [], transaction)
    return
  }

  const appIds = await _getLeafAppIds(fog, transaction)
  const accounts = []
  for (const appId of appIds) {
    accounts.push(await NatsAuthService.ensureAccountForApplication(appId, transaction))
  }
  await NatsAuthService.revokeStaleLeafUsersForFog(fog, accounts.map((account) => account.id), transaction)

  const credsData = {}
  for (const account of accounts) {
    const { user } = await NatsAuthService.ensureLeafUserForAccount(account.id, slugifyName(fog.name), transaction, fog.natsMicroserviceUuid || null)
    try {
      const secret = await SecretService.getSecretEndpoint(user.credsSecretName, transaction)
      if (secret && secret.data) {
        const credsKey = Object.keys(secret.data).find((k) => k.endsWith('.creds')) || `${slugifyName(account.name)}/${slugifyName(user.name)}.creds`
        const content = secret.data[credsKey]
        if (content) {
          const value = typeof content === 'string' ? content : Buffer.from(content, 'base64').toString('utf8')
          credsData[`${slugifyName(account.name)}/${slugifyName(user.name)}.creds`] = value
        }
      }
    } catch (err) {
      if (err.name !== 'NotFoundError') {
        throw err
      }
    }
  }

  const { account: leafSystemAccount, user: leafSystemUser } = await NatsAuthService.ensureLeafSystemAccountUser(fog, transaction)
  try {
    const secret = await SecretService.getSecretEndpoint(leafSystemUser.credsSecretName, transaction)
    if (secret && secret.data) {
      const credsKey = `${slugifyName(leafSystemAccount.name)}/${slugifyName(leafSystemUser.name)}.creds`
      const content = secret.data[credsKey]
      if (content) {
        const value = typeof content === 'string' ? content : Buffer.from(content, 'base64').toString('utf8')
        credsData[credsKey] = value
      }
    }
  } catch (err) {
    if (err.name !== 'NotFoundError') {
      throw err
    }
  }

  if (Object.keys(credsData).length === 0) {
    return
  }

  const leafCredsMapName = natsLeafCredsConfigMap(fog)
  const existing = await ConfigMapManager.getConfigMap(leafCredsMapName, transaction)
  const credsDataUnchanged = existing && _configMapDataHash(existing.data) === _configMapDataHash(credsData)
  if (!credsDataUnchanged) {
    if (existing) {
      await ConfigMapService.updateConfigMapEndpoint(leafCredsMapName, { data: credsData, immutable: false }, transaction)
    } else {
      await ConfigMapService.createConfigMapEndpoint({ name: leafCredsMapName, data: credsData, immutable: false, useVault: true }, transaction)
    }
    await _noteLeafConfigMapChange(fog, true, transaction)
  }

  await _ensureVolumeMount(leafCredsMapName, { configMapName: leafCredsMapName }, transaction)
  await VolumeMountService.linkVolumeMountEndpoint(leafCredsMapName, [fog.uuid], transaction)
  await _ensureVolumeMapping(fog.natsMicroserviceUuid, leafCredsMapName, NATS_CREDS_DIR, 'ro', 'volumeMount', transaction)
}

async function _buildLeafRemotes (fog, natsInstance, transaction) {
  await _buildLeafCredsConfigMap(fog, natsInstance, transaction)
}

/**
 * Ensures leaf user and creds configmap for a fog that has a NATS leaf instance.
 * Call after creating or updating a microservice with natsAccess so the leaf gets creds for that app.
 * Uses the same transaction so the new/updated microservice is visible to _getLeafAppIds.
 */
async function ensureLeafCredsForFog (fogUuid, transaction) {
  const fog = await FogManager.findOne({ uuid: fogUuid }, transaction)
  if (!fog) {
    return
  }
  const natsInstance = await NatsInstanceManager.findByFog(fog.uuid, transaction)
  if (!natsInstance) {
    return
  }
  const natsMicroservice = await MicroserviceManager.findOne({
    iofogUuid: fog.uuid,
    name: getSystemMicroserviceName('nats')
  }, transaction)
  if (natsMicroservice) {
    fog.natsMicroserviceUuid = natsMicroservice.uuid
  }
  if (natsInstance.isLeaf) {
    await _buildLeafRemotes(fog, natsInstance, transaction)
    const jwtBundle = await _buildJwtBundle(fog, natsInstance.isLeaf, transaction)
    const bundleChanged = await _ensureJwtBundleConfigMap(natsJwtBundleConfigMap(fog), jwtBundle, transaction)
    await _noteLeafConfigMapChange(fog, bundleChanged, transaction)
  }
}

function _leafRemoteUrl (dest) {
  if (!dest || dest.host == null) {
    return null
  }
  const host = String(dest.host).trim()
  if (!host) {
    return null
  }
  const port = dest.leafPort || DEFAULT_LEAF_PORT
  return `tls://${host}:${port}`
}

async function _computeLeafRemotesForInstance (fog, natsInstance, transaction, certName) {
  const remotes = []
  const upstreamConnections = await NatsConnectionManager.findAllWithNats(
    { sourceNats: natsInstance.id },
    transaction
  )
  if (!upstreamConnections || upstreamConnections.length === 0) {
    return remotes
  }
  const urls = []
  const seenUrls = new Set()
  for (const upstream of upstreamConnections) {
    const url = _leafRemoteUrl(upstream && upstream.dest)
    if (!url || seenUrls.has(url)) {
      continue
    }
    seenUrls.add(url)
    urls.push(url)
  }
  if (urls.length === 0) {
    return remotes
  }
  const tlsConfig = certName
    ? {
        ca_file: `${NATS_CERTS_DIR}/${certName}/ca.crt`,
        cert_file: `${NATS_CERTS_DIR}/${certName}/tls.crt`,
        key_file: `${NATS_CERTS_DIR}/${certName}/tls.key`,
        verify: true,
        handshake_first: true,
        timeout: '3s'
      }
    : undefined
  const leafUserName = `leaf-${slugifyName(fog.name)}`
  const appIds = await _getLeafAppIds(fog, transaction)
  for (const appId of appIds) {
    const account = await NatsAuthService.ensureAccountForApplication(appId, transaction)
    const remote = {
      urls: urls.slice(),
      account: account.publicKey,
      credentials: `${NATS_CREDS_DIR}/${slugifyName(account.name)}/${slugifyName(leafUserName)}.creds`
    }
    if (tlsConfig) {
      remote.tls = tlsConfig
    }
    remotes.push(remote)
  }
  return remotes
}

// Routes matching this pattern are considered created by the K8s operator and are preserved when patching the hub ConfigMap.
const DEFAULT_OPERATOR_ROUTE_PATTERN = /nats-headless/

function _isOperatorRoute (route) {
  if (typeof route !== 'string') return false
  return DEFAULT_OPERATOR_ROUTE_PATTERN.test(route)
}

function mergeK8sHubClusterRoutes (currentRoutes, desiredControllerRoutes) {
  const operatorRoutes = (currentRoutes || []).filter(r => typeof r === 'string' && _isOperatorRoute(r))
  return [...operatorRoutes, ...(desiredControllerRoutes || [])]
}

async function _getControllerManagedClusterRoutes (transaction) {
  const allServerInstances = await NatsInstanceManager.findAll({ isLeaf: false }, transaction)
  const routes = []
  for (const inst of allServerInstances || []) {
    if (!inst.host || inst.iofogUuid == null) {
      continue
    }
    routes.push(`nats://${inst.host}:${inst.clusterPort || DEFAULT_CLUSTER_PORT}`)
  }
  return routes
}

function _peerClusterRoute (peer) {
  if (!peer || peer.host == null) {
    return null
  }
  const host = String(peer.host).trim()
  if (!host) {
    return null
  }
  return `nats://${host}:${peer.clusterPort || DEFAULT_CLUSTER_PORT}`
}

function _serverConfigTemplate (clusterRoutes) {
  if (!clusterRoutes || clusterRoutes.length === 0) {
    return readTemplate('server-no-cluster.conf')
  }
  return readTemplate('server.conf')
}

async function _computeClusterRoutesForInstance (natsInstance, transaction) {
  if (!natsInstance || natsInstance.isLeaf || natsInstance.id == null) {
    return []
  }
  const connections = await NatsConnectionManager.findAllWithNats(
    { sourceNats: natsInstance.id },
    transaction
  )
  const ownHost = natsInstance.host == null ? '' : String(natsInstance.host).trim()
  const routes = []
  const seen = new Set()
  for (const connection of connections || []) {
    const dest = connection.dest
    if (!dest || dest.id === natsInstance.id || dest.isLeaf) {
      continue
    }
    const host = dest.host == null ? '' : String(dest.host).trim()
    if (ownHost && host === ownHost) {
      continue
    }
    const route = _peerClusterRoute(dest)
    if (!route || seen.has(route)) {
      continue
    }
    seen.add(route)
    routes.push(route)
  }
  return routes
}

async function _patchK8sHubConfigMapClusterRoutesExternal (desiredControllerRoutes) {
  const configMap = await K8sClient.getConfigMap(K8S_NATS_SERVER_CONFIG_MAP, { ignoreNotFound: true })
  if (!configMap || !configMap.data) {
    logger.debug(`Hub ConfigMap ${K8S_NATS_SERVER_CONFIG_MAP} not found or empty (expected before operator creates it)`)
    return
  }
  const configKey = NATS_CONFIG_KEY
  const content = configMap.data[configKey]
  if (!content) {
    throw new Error(`Key ${configKey} not found in ConfigMap ${K8S_NATS_SERVER_CONFIG_MAP}`)
  }
  const routesMatch = content.match(/routes:\s*(\[[^\]]*\])/m)
  if (!routesMatch) {
    throw new Error(`Could not find routes in ${K8S_NATS_SERVER_CONFIG_MAP}`)
  }
  let currentRoutes
  try {
    currentRoutes = JSON.parse(routesMatch[1])
  } catch (e) {
    throw new Error(`Invalid routes JSON in ${K8S_NATS_SERVER_CONFIG_MAP}: ${e.message}`)
  }
  if (!Array.isArray(currentRoutes)) {
    currentRoutes = []
  }
  const newRoutes = mergeK8sHubClusterRoutes(currentRoutes, desiredControllerRoutes)
  const newRoutesJson = JSON.stringify(newRoutes)
  const newContent = content.replace(/routes:\s*\[[^\]]*\]/m, `routes: ${newRoutesJson}`)
  await K8sClient.patchConfigMap(K8S_NATS_SERVER_CONFIG_MAP, { data: { [configKey]: newContent } }, { ignoreNotFound: true })
}

async function _patchK8sJwtBundleExternal (fullServerJwtBundle) {
  const existing = await K8sClient.getConfigMap(K8S_NATS_JWT_BUNDLE_CONFIG_MAP, { ignoreNotFound: true })
  const existingData = existing && existing.data ? existing.data : null
  const bundle = { ...fullServerJwtBundle }
  const leaving = _accountKeysLeavingBundle(existingData, bundle)
  if (leaving.length > 0) {
    const created = await runInTransaction(
      (transaction) => NatsAuthService.ensureDeleteClaimsForAccountKeys(leaving, transaction),
      { priority: PRIORITY_BACKGROUND, label: 'nats.k8sHubBundleDeleteClaims' }
    )
    for (const deleteClaim of created || []) {
      bundle[NatsAuthService.deleteClaimBundleKey(deleteClaim.accountPublicKey)] = deleteClaim.claim
    }
  }
  const newHash = _configMapDataHash(bundle)
  const unchanged = existingData && _configMapDataHash(existingData) === newHash
  if (!unchanged) {
    await K8sClient.replaceConfigMapData(K8S_NATS_JWT_BUNDLE_CONFIG_MAP, bundle, { ignoreNotFound: true })
  }
}

function _replaceOperatorJwtLine (content, operatorJwt) {
  const match = content.match(/^operator\s*=\s*(\S+)\s*$/m)
  if (!match) {
    return { status: 'missing-line' }
  }
  if (match[1] === operatorJwt) {
    return { status: 'unchanged' }
  }
  return {
    status: 'changed',
    content: content.replace(/^operator\s*=\s*\S+\s*$/m, `operator = ${operatorJwt}`)
  }
}

async function _patchK8sHubOperatorJwtOnce (operatorJwt) {
  const configMap = await K8sClient.getConfigMap(K8S_NATS_SERVER_CONFIG_MAP, { ignoreNotFound: true })
  if (!configMap || !configMap.data) {
    logger.debug(`Hub ConfigMap ${K8S_NATS_SERVER_CONFIG_MAP} not found or empty (expected before operator creates it)`)
    return
  }
  const content = configMap.data[NATS_CONFIG_KEY]
  if (!content) {
    logger.warn(`Key ${NATS_CONFIG_KEY} not found in ConfigMap ${K8S_NATS_SERVER_CONFIG_MAP}`)
    return
  }
  const replaced = _replaceOperatorJwtLine(content, operatorJwt)
  if (replaced.status === 'missing-line') {
    logger.warn(`Could not find operator line in ${K8S_NATS_SERVER_CONFIG_MAP}`)
    return
  }
  if (replaced.status === 'unchanged') {
    return
  }
  await K8sClient.patchConfigMap(
    K8S_NATS_SERVER_CONFIG_MAP,
    { data: { [NATS_CONFIG_KEY]: replaced.content } },
    { ignoreNotFound: true }
  )
}

async function _patchK8sHubOperatorJwtExternal (operatorJwt) {
  try {
    await _patchK8sHubOperatorJwtOnce(operatorJwt)
  } catch (error) {
    if (!K8sClient.isK8sConflict(error)) {
      throw error
    }
    await _patchK8sHubOperatorJwtOnce(operatorJwt)
  }
}

async function _rolloutNatsStatefulSetExternal () {
  await K8sClient.rolloutStatefulSet('nats')
}

function _resolveParentTransaction (maybeTransaction, explicitlyPassed) {
  if (explicitlyPassed && isSequelizeTransaction(maybeTransaction)) {
    return maybeTransaction
  }
  const active = getActiveTransaction()
  if (active) {
    return active
  }
  if (isTest() && explicitlyPassed && maybeTransaction != null && typeof maybeTransaction === 'object') {
    return maybeTransaction
  }
  return null
}

function _scheduleK8sAfterCommit (transaction, fn) {
  const run = () => Promise.resolve(fn()).catch((err) => {
    logger.warn(`Deferred NATS K8s work failed: ${err.message}`)
  })

  if (transaction && typeof transaction.afterCommit === 'function') {
    transaction.afterCommit(run)
    return
  }

  if (isTest()) {
    return run()
  }
}

async function _applyEnsureNatsK8sExternal (k8sHubPatch, k8sRollout) {
  if (!k8sHubPatch) {
    return
  }
  try {
    await _patchK8sHubConfigMapClusterRoutesExternal(k8sHubPatch)
  } catch (err) {
    logger.warn(`Failed to patch Kubernetes NATS hub ConfigMap cluster routes: ${err.message}`)
    return
  }
  if (!k8sRollout) {
    return
  }
  try {
    await _rolloutNatsStatefulSetExternal()
  } catch (rolloutErr) {
    logger.warn(`Failed to rollout NATS StatefulSet after hub ConfigMap patch: ${rolloutErr.message}`)
  }
}

async function _applyCleanupNatsK8sExternal (k8sCleanup) {
  if (!k8sCleanup) {
    return
  }
  try {
    await _patchK8sHubConfigMapClusterRoutesExternal(k8sCleanup.desiredControllerRoutes)
    if (k8sCleanup.rollout) {
      try {
        await _rolloutNatsStatefulSetExternal()
      } catch (rolloutErr) {
        logger.warn(`Failed to rollout NATS StatefulSet after hub ConfigMap patch: ${rolloutErr.message}`)
      }
    }
  } catch (err) {
    logger.warn(`Failed to patch Kubernetes NATS hub ConfigMap cluster routes after cleanup: ${err.message}`)
  }
}

async function _applyK8sHubAuthExternal ({ fullServerJwtBundle, hubOperatorJwt } = {}) {
  if (fullServerJwtBundle) {
    try {
      await _patchK8sJwtBundleExternal(fullServerJwtBundle)
    } catch (err) {
      logger.warn(`Failed to patch Kubernetes NATS hub JWT bundle ConfigMap: ${err.message}`)
    }
  }
  if (!hubOperatorJwt) {
    return
  }
  try {
    await _patchK8sHubOperatorJwtExternal(hubOperatorJwt)
  } catch (err) {
    logger.warn(`Failed to patch Kubernetes NATS hub operator JWT: ${err.message}`)
  }
}

function _clusterConfigRequiresRebuild (oldRoutes, newRoutes) {
  const oldList = oldRoutes || []
  const newList = newRoutes || []
  const oldClustered = oldList.length > 0
  const newClustered = newList.length > 0
  if (oldClustered !== newClustered) {
    return true
  }
  if (!oldClustered || newList.length >= oldList.length) {
    return false
  }
  const oldSet = new Set(oldList)
  return newList.every((route) => oldSet.has(route))
}

function _sameRouteSet (left, right) {
  const leftList = left || []
  const rightList = right || []
  if (leftList.length !== rightList.length) {
    return false
  }
  const leftSet = new Set(leftList)
  return rightList.every((route) => leftSet.has(route))
}

function _controllerClusterRouteUpdate (oldRoutes, newRoutes) {
  const nextRoutes = newRoutes || []
  if (_sameRouteSet(oldRoutes, nextRoutes)) {
    return { k8sHubPatch: null, k8sRollout: false }
  }
  return {
    k8sHubPatch: nextRoutes,
    k8sRollout: _clusterConfigRequiresRebuild(oldRoutes, nextRoutes)
  }
}

async function _renderAndPersistNatsConfig (fog, natsInstance, certName, mqttCertName, configMapName, configKey, template, isHub, isServerMode, transaction) {
  const systemAccount = isServerMode
    ? await NatsAuthService.ensureSystemAccount(transaction)
    : await NatsAuthService.ensureLeafSystemAccount(fog, transaction)
  const operator = await NatsAuthService.ensureOperator(transaction)
  const clusterRoutes = (isHub || isServerMode) ? await _computeClusterRoutesForInstance(natsInstance, transaction) : []
  if (isHub || isServerMode) {
    template = _serverConfigTemplate(clusterRoutes)
  }
  const leafRemotes = isServerMode ? [] : await _computeLeafRemotesForInstance(fog, natsInstance, transaction, certName)
  const jetstreamKey = await _ensureJetstreamKey(fog, transaction)
  const jetstreamDomain = isHub || isServerMode
    ? (process.env.CONTROLLER_NAMESPACE || config.get('app.namespace'))
    : fog.name
  const leafAdvertiseHose = fog.host || fog.ipAddress || fog.ipAddressExternal
  const jsMaxMemory = _normalizeJetstreamSize(natsInstance.jsMemoryStoreSize, DEFAULT_JS_MEMORY_STORE_SIZE)
  const jsMaxFile = _normalizeJetstreamSize(natsInstance.jsStorageSize, DEFAULT_JS_STORAGE_SIZE)
  const serverName = (fog && fog.name) || (fog && fog.uuid) || 'nats'
  const variables = {
    OPERATOR_JWT: operator ? operator.jwt : undefined,
    SYSTEM_ACCOUNT: systemAccount.publicKey,
    NATS_CLUSTER_ROUTES: JSON.stringify(clusterRoutes),
    NATS_LEAF_REMOTES: JSON.stringify(leafRemotes),
    CONTROLLER_NAME: (process.env.CONTROLLER_NAME || config.get('app.name')),
    SERVER_NAME: _escapeConfString(serverName),
    JETSTREAM_DOMAIN: _escapeConfString(jetstreamDomain),
    JETSTREAM_KEY: _escapeConfString(jetstreamKey.jsk),
    JETSTREAM_PREV_KEY: _escapeConfString(jetstreamKey.prevKey || ''),
    NATS_SERVER_PORT: natsInstance.serverPort,
    NATS_LEAF_PORT: natsInstance.leafPort,
    NATS_LEAF_ADVERTISE: leafAdvertiseHose,
    NATS_CLUSTER_PORT: natsInstance.clusterPort,
    NATS_MQTT_PORT: natsInstance.mqttPort,
    NATS_HTTP_PORT: natsInstance.httpPort,
    NATS_TLS_DIR: NATS_CERTS_DIR,
    NATS_CERT_NAME: certName,
    NATS_MQTT_CERT_NAME: mqttCertName,
    NATS_JWT_DIR,
    NATS_JS_MAX_MEMORY_STORE: jsMaxMemory,
    NATS_JS_MAX_FILE_STORE: jsMaxFile
  }
  const renderedTemplate = renderTemplate(template, variables)
  await _ensureConfigMap(configMapName, { [configKey]: renderedTemplate }, transaction)
  return renderedTemplate
}

async function _ensureJetstreamKey (fog, transaction) {
  const secretName = natsJetstreamKeySecretName(fog)
  try {
    const secret = await SecretService.getSecretEndpoint(secretName, transaction)
    if (secret && secret.data && secret.data.jsk) {
      return { secretName, jsk: secret.data.jsk }
    }
  } catch (error) {
    if (error.name !== 'NotFoundError') {
      throw error
    }
  }

  const key = crypto.randomBytes(32).toString('base64')
  await SecretService.createSecretEndpoint({
    name: secretName,
    type: 'Opaque',
    data: { jsk: key }
  }, transaction)
  return { secretName, jsk: key }
}

function _sameIdSet (left, right) {
  if (left.size !== right.size) {
    return false
  }
  for (const id of left) {
    if (!right.has(id)) {
      return false
    }
  }
  return true
}

async function _directDestinationIds (sourceId, transaction) {
  const connections = await NatsConnectionManager.findAllWithNats({ sourceNats: sourceId }, transaction)
  const ids = new Set()
  for (const connection of connections || []) {
    if (connection.dest && connection.dest.id != null) {
      ids.add(connection.dest.id)
    }
  }
  return ids
}

async function _leafUpstreamReaches (startId, forbiddenIds, transaction) {
  const seen = new Set([startId])
  const queue = [startId]
  while (queue.length > 0) {
    const id = queue.shift()
    const connections = await NatsConnectionManager.findAllWithNats({ sourceNats: id }, transaction)
    for (const connection of connections || []) {
      const dest = connection.dest
      if (!dest || dest.id == null) {
        continue
      }
      if (forbiddenIds.has(dest.id)) {
        return true
      }
      if (!dest.isLeaf || seen.has(dest.id)) {
        continue
      }
      seen.add(dest.id)
      queue.push(dest.id)
    }
  }
  return false
}

async function _repairServerClusterMesh (transaction) {
  const servers = await NatsInstanceManager.findAll({ isLeaf: false }, transaction) || []
  const serverIds = new Set(servers.map((server) => server.id))
  // Only server-sourced rows belong to the mesh. A leaf upstream that names a server stays.

  for (const server of servers) {
    const existing = await NatsConnectionManager.findAllWithNats({ sourceNats: server.id }, transaction) || []
    const keptDestIds = new Set()
    for (const connection of existing) {
      const destId = connection.dest && connection.dest.id
      const destIsServer = destId != null && destId !== server.id && serverIds.has(destId)
      if (!destIsServer || keptDestIds.has(destId)) {
        if (connection.id != null) {
          await NatsConnectionManager.delete({ id: connection.id }, transaction)
        }
        continue
      }
      keptDestIds.add(destId)
    }
    for (const other of servers) {
      if (other.id === server.id || keptDestIds.has(other.id)) {
        continue
      }
      await NatsConnectionManager.create({
        sourceNats: server.id,
        destNats: other.id
      }, transaction)
    }
  }
}

async function _replaceLeafUpstreamConnections (sourceId, upstreamNats, transaction) {
  const existingConnections = await NatsConnectionManager.findAllWithNats(
    { sourceNats: sourceId },
    transaction
  ) || []
  const desiredDestIds = new Set((upstreamNats || []).map((node) => node.id))
  const existingDestIds = new Set()
  for (const connection of existingConnections) {
    const destId = connection.dest && connection.dest.id
    if (!destId || !desiredDestIds.has(destId) || existingDestIds.has(destId)) {
      await NatsConnectionManager.delete({ id: connection.id }, transaction)
      continue
    }
    existingDestIds.add(destId)
  }
  for (const upstream of upstreamNats || []) {
    if (!existingDestIds.has(upstream.id)) {
      await NatsConnectionManager.create({
        sourceNats: sourceId,
        destNats: upstream.id
      }, transaction)
    }
  }
}

async function _flagClusterRouteRebuilds (oldRoutesByInstanceId, transaction) {
  const servers = await NatsInstanceManager.findAll({ isLeaf: false }, transaction) || []
  for (const server of servers) {
    const oldRoutes = (oldRoutesByInstanceId && oldRoutesByInstanceId.get(server.id)) || []
    const newRoutes = await _computeClusterRoutesForInstance(server, transaction)
    if (!_clusterConfigRequiresRebuild(oldRoutes, newRoutes) || !server.iofogUuid) {
      continue
    }
    const natsMicroservice = await MicroserviceManager.findOne({
      iofogUuid: server.iofogUuid,
      name: getSystemMicroserviceName('nats')
    }, transaction)
    if (!natsMicroservice) {
      continue
    }
    await MicroserviceManager.update({ uuid: natsMicroservice.uuid }, { rebuild: true }, transaction)
    await ChangeTrackingService.update(server.iofogUuid, ChangeTrackingService.events.microserviceList, transaction)
  }
}

async function _validateAndReturnUpstreamNats (upstreamNatsIds, isSystemFog, defaultHub, transaction, sourceInstance) {
  if (upstreamNatsIds == null) {
    if (!defaultHub) {
      if (isSystemFog) {
        return []
      }
      throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_NATS, Constants.DEFAULT_NATS_HUB_NAME))
    }
    return [defaultHub]
  }

  const resolved = []
  for (const upstreamId of upstreamNatsIds) {
    let upstreamNatsInstance = upstreamId === Constants.DEFAULT_NATS_HUB_NAME
      ? defaultHub
      : await NatsInstanceManager.findOne({ iofogUuid: upstreamId }, transaction)
    if (!upstreamNatsInstance && upstreamId !== Constants.DEFAULT_NATS_HUB_NAME) {
      const fog = await FogManager.findOne({ name: upstreamId }, transaction)
      if (!fog) {
        throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_NATS, upstreamId))
      }
      upstreamNatsInstance = await NatsInstanceManager.findOne({ iofogUuid: fog.uuid }, transaction)
    }
    if (!upstreamNatsInstance) {
      throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_NATS, upstreamId))
    }
    resolved.push(upstreamNatsInstance)
  }

  const upstreamNats = []
  const seenIds = new Set()
  for (const instance of resolved) {
    if (seenIds.has(instance.id)) {
      continue
    }
    seenIds.add(instance.id)
    upstreamNats.push(instance)
  }
  if (upstreamNats.length === 0) {
    return []
  }

  const allServers = upstreamNats.every((instance) => !instance.isLeaf)
  const allLeaves = upstreamNats.every((instance) => instance.isLeaf)
  if (!allServers && !allLeaves) {
    throw new Errors.ValidationError(ErrorMessages.NATS_UPSTREAM_MIXED)
  }
  if (sourceInstance && upstreamNats.some((instance) => instance.id === sourceInstance.id)) {
    throw new Errors.ValidationError(ErrorMessages.NATS_UPSTREAM_SELF)
  }
  if (!allLeaves) {
    return upstreamNats
  }

  const namedIds = new Set(upstreamNats.map((instance) => instance.id))
  const sourceId = sourceInstance && sourceInstance.id
  for (const parent of upstreamNats) {
    const forbiddenIds = new Set(namedIds)
    if (sourceId != null) {
      forbiddenIds.add(sourceId)
    }
    forbiddenIds.delete(parent.id)
    const reaches = await _leafUpstreamReaches(parent.id, forbiddenIds, transaction)
    if (reaches) {
      throw new Errors.ValidationError(ErrorMessages.NATS_UPSTREAM_CYCLE)
    }
  }

  if (upstreamNats.length >= 2) {
    const destinationSets = []
    for (const parent of upstreamNats) {
      destinationSets.push(await _directDestinationIds(parent.id, transaction))
    }
    const first = destinationSets[0]
    for (const other of destinationSets.slice(1)) {
      if (!_sameIdSet(first, other)) {
        throw new Errors.ValidationError(ErrorMessages.NATS_UPSTREAM_UNEQUAL)
      }
    }
  }

  return upstreamNats
}

async function _storeNatsUpstreams (savedInstance, fog, natsConfig, defaultHub, transaction) {
  if (!savedInstance.isLeaf) {
    // A server does not store the submitted upstream list.
    await _repairServerClusterMesh(transaction)
    return
  }

  let upstreamIds = natsConfig && natsConfig.upstreamNatsServers
  if (typeof upstreamIds === 'string') {
    try {
      upstreamIds = JSON.parse(upstreamIds)
    } catch (error) {
      upstreamIds = []
    }
  }
  const upstreamNats = await _validateAndReturnUpstreamNats(
    upstreamIds,
    fog.isSystem === true,
    defaultHub,
    transaction,
    savedInstance
  )
  const previousConnections = await NatsConnectionManager.findAllWithNats(
    { sourceNats: savedInstance.id },
    transaction
  ) || []
  await _replaceLeafUpstreamConnections(savedInstance.id, upstreamNats, transaction)
  await _enqueueLeafUpstreamRefresh(savedInstance, previousConnections, upstreamNats, transaction)
}

async function _enqueueLeafUpstreamRefresh (savedInstance, previousConnections, upstreamNats, transaction) {
  const previousIds = new Set()
  const previousLeafById = new Map()
  for (const connection of previousConnections || []) {
    const dest = connection && connection.dest
    if (!dest || dest.id == null) {
      continue
    }
    previousIds.add(dest.id)
    if (dest.isLeaf && dest.iofogUuid) {
      previousLeafById.set(dest.id, dest)
    }
  }
  const nextIds = new Set()
  const nextLeafById = new Map()
  for (const upstream of upstreamNats || []) {
    if (!upstream || upstream.id == null) {
      continue
    }
    nextIds.add(upstream.id)
    if (upstream.isLeaf && upstream.iofogUuid) {
      nextLeafById.set(upstream.id, upstream)
    }
  }
  if (_sameIdSet(previousIds, nextIds)) {
    return
  }
  const fogUuids = new Set()
  if (savedInstance && savedInstance.isLeaf && savedInstance.iofogUuid) {
    fogUuids.add(savedInstance.iofogUuid)
  }
  const changedParents = []
  for (const [id, dest] of previousLeafById) {
    if (!nextIds.has(id)) {
      fogUuids.add(dest.iofogUuid)
      changedParents.push(dest)
    }
  }
  for (const [id, dest] of nextLeafById) {
    if (!previousIds.has(id)) {
      fogUuids.add(dest.iofogUuid)
      changedParents.push(dest)
    }
  }
  for (const parent of changedParents) {
    await _addAncestorLeafFogs(parent, fogUuids, transaction)
  }
  if (fogUuids.size === 0) {
    return
  }
  await ReconcileOutboxManager.enqueueNats({
    reason: 'leaf-upstream-changed',
    fogUuids: [...fogUuids]
  }, transaction)
}

async function _ensureNatsMicroservice (fog, mode, transaction) {
  const application = await ensureSystemApplication(fog, transaction)
  const name = getSystemMicroserviceName('nats')
  let microservice = await MicroserviceManager.findOne({
    name,
    applicationId: application.id
  }, transaction)

  if (!microservice) {
    const catalog = await CatalogService.getNatsCatalogItem(transaction)
    if (!catalog) {
      throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_CATALOG_ITEM_ID, 'NATS'))
    }
    const data = {
      uuid: AppHelper.generateUUID(),
      name,
      config: '{}',
      catalogItemId: catalog.id,
      iofogUuid: fog.uuid,
      hostNetworkMode: false,
      isPrivileged: false,
      logSize: 1,
      schedule: 1,
      configLastUpdated: Date.now(),
      applicationId: application.id
    }
    const capAddValues = [
      { capAdd: 'NET_RAW' }
    ]
    microservice = await MicroserviceManager.create(data, transaction)
    await MicroserviceStatusManager.create({ microserviceUuid: microservice.uuid }, transaction)
    await MicroserviceExecStatusManager.create({ microserviceUuid: microservice.uuid }, transaction)
    for (const capAdd of capAddValues) {
      await MicroserviceCapAddManager.create({
        microserviceUuid: data.uuid,
        capAdd: capAdd.capAdd
      }, transaction)
    }
    const jetstreamMappingCreated = await _ensureVolumeMapping(microservice.uuid, `${fog.name}-nats-jetstream`, '/home/runner/data', 'rw', 'volume', transaction)
    microservice._volumeMappingCreated = jetstreamMappingCreated
  }

  fog.natsMicroserviceUuid = microservice.uuid

  const defaultHealthCheck = {
    test: ['CMD-SHELL', "curl -f http://localhost:8222/healthz | grep -q 'status.*ok' || exit 1"],
    interval: 30,
    timeout: 10,
    startPeriod: 60,
    retries: 3
  }
  const existingHealthCheck = await MicroserviceHealthCheckManager.findOne(
    { microserviceUuid: microservice.uuid },
    transaction
  )
  const healthCheckData = {
    microserviceUuid: microservice.uuid,
    test: JSON.stringify(defaultHealthCheck.test),
    interval: defaultHealthCheck.interval,
    timeout: defaultHealthCheck.timeout,
    startPeriod: defaultHealthCheck.startPeriod,
    retries: defaultHealthCheck.retries
  }
  if (existingHealthCheck) {
    await MicroserviceHealthCheckManager.update(
      { microserviceUuid: microservice.uuid },
      {
        test: healthCheckData.test,
        interval: healthCheckData.interval,
        timeout: healthCheckData.timeout,
        startPeriod: healthCheckData.startPeriod,
        retries: healthCheckData.retries
      },
      transaction
    )
  } else {
    await MicroserviceHealthCheckManager.create(healthCheckData, transaction)
  }

  const { created: saVolumeCreated } = await MicroservicesService.injectServiceAccountVolume(
    microservice,
    transaction
  )
  await MicroservicesService.createOrUpdateServiceAccountForMicroservice(
    microservice.uuid,
    microservice.name,
    null,
    transaction
  )
  if (saVolumeCreated) {
    microservice._volumeMappingCreated = true
  }

  return microservice
}

/**
 * Removes leaf-only artifacts when a fog transitions from leaf to server: volume mappings,
 * mount endpoints, leaf JWT bundle and leaf creds ConfigMaps, and DB leaf system account/user.
 * Call only when instance was leaf and is now server.
 */
async function _removeLeafOnlyArtifactsForFog (fog, microservice, transaction) {
  const leafArtifacts = await NatsAuthService.getLeafSystemArtifactSecretNames(fog, transaction)
  const mountNamesToRemove = [
    natsJwtBundleConfigMap(fog),
    natsLeafCredsConfigMap(fog)
  ]
  if (leafArtifacts && leafArtifacts.credsSecretName) {
    mountNamesToRemove.push(leafArtifacts.credsSecretName)
  }
  for (const mountName of mountNamesToRemove) {
    await VolumeMappingManager.delete({
      microserviceUuid: microservice.uuid,
      hostDestination: mountName,
      type: 'volumeMount'
    }, transaction)
    try {
      await VolumeMountService.unlinkVolumeMountEndpoint(mountName, [fog.uuid], transaction)
    } catch (error) {
      if (error.name !== 'NotFoundError') throw error
    }
    try {
      const linkedFogs = await VolumeMountService.findVolumeMountedFogNodes(mountName, transaction)
      if (!linkedFogs || linkedFogs.length === 0) {
        await VolumeMountService.deleteVolumeMountEndpoint(mountName, transaction)
      }
    } catch (error) {
      if (error.name !== 'NotFoundError') throw error
    }
  }
  for (const configMapName of [natsJwtBundleConfigMap(fog), natsLeafCredsConfigMap(fog)]) {
    try {
      await ConfigMapService.deleteConfigMapEndpoint(configMapName, transaction)
    } catch (error) {
      if (error.name !== 'NotFoundError') throw error
    }
  }
  await NatsAuthService.deleteLeafSystemArtifactsForFog(fog, transaction)
}

async function ensureNatsForFogCertPrepDb (fog, natsConfig, transaction) {
  const mode = (natsConfig && natsConfig.mode) || 'leaf'
  if (mode === 'none') {
    return null
  }
  const { serverCertName, mqttCertName } = await _ensureNatsCertificates(fog, transaction)
  const jetstreamKey = await _ensureJetstreamKey(fog, transaction)
  return { serverCertName, mqttCertName, jetstreamKey }
}

async function _resolveNatsEnsureContext (fog, natsConfig, transaction) {
  const mode = (natsConfig && natsConfig.mode) || 'leaf'
  if (mode === 'none') {
    return null
  }

  const existingHub = await NatsInstanceManager.findOne({ isHub: true }, transaction)
  let isHub
  let isLeaf
  if (_isKubernetesControlPlane()) {
    isHub = false
    isLeaf = (mode === 'leaf')
  } else {
    isHub = (existingHub && existingHub.iofogUuid === fog.uuid) || (!existingHub && fog.isSystem === true && mode === 'server')
    isLeaf = (mode === 'leaf')
  }

  const serverPort = (natsConfig && natsConfig.serverPort) || DEFAULT_SERVER_PORT
  const leafPort = (natsConfig && natsConfig.leafPort) || DEFAULT_LEAF_PORT
  const clusterPort = (natsConfig && natsConfig.clusterPort) || DEFAULT_CLUSTER_PORT
  const mqttPort = (natsConfig && natsConfig.mqttPort) || DEFAULT_MQTT_PORT
  const httpPort = (natsConfig && natsConfig.httpPort) || DEFAULT_HTTP_PORT

  return {
    mode,
    isHub,
    isLeaf,
    serverPort,
    leafPort,
    clusterPort,
    mqttPort,
    httpPort,
    configMapName: natsConfigMapName(fog),
    configKey: NATS_CONFIG_KEY,
    template: !isLeaf ? readTemplate('server.conf') : readTemplate('leaf.conf'),
    jwtBundleConfigMapName: isLeaf ? natsJwtBundleConfigMap(fog) : K8S_NATS_JWT_BUNDLE_CONFIG_MAP
  }
}

async function ensureNatsForFogAuthPrepDb (fog, natsConfig, prep, transaction) {
  if (!prep) {
    return null
  }
  const ctx = await _resolveNatsEnsureContext(fog, natsConfig, transaction)
  if (!ctx) {
    return null
  }

  const { isHub, isLeaf, jwtBundleConfigMapName } = ctx

  if (isLeaf) {
    const jwtBundle = await _buildJwtBundle(fog, true, transaction)
    const bundleChanged = await _ensureJwtBundleConfigMap(natsJwtBundleConfigMap(fog), jwtBundle, transaction)
    await _noteLeafConfigMapChange(fog, bundleChanged, transaction)
  } else {
    const fullJwtBundle = await _buildHubJwtBundle(transaction)
    await _ensureJwtBundleConfigMap(K8S_NATS_JWT_BUNDLE_CONFIG_MAP, fullJwtBundle, transaction)
  }

  let sysCredsSecretName = null
  if (isHub) {
    const { user: hubSysUser } = await NatsAuthService.ensureSysUserForServer({ isHub: true }, transaction)
    sysCredsSecretName = hubSysUser.credsSecretName
  } else if (!isLeaf) {
    const { user: serverSysUser } = await NatsAuthService.ensureSysUserForServer({ isHub: false, fog }, transaction)
    sysCredsSecretName = serverSysUser.credsSecretName
  }

  return { ...ctx, sysCredsSecretName, jwtBundleConfigMapName }
}

async function ensureNatsForFogTopologyDb (fog, natsConfig, prep, authCtx, transaction) {
  if (!prep || !authCtx) {
    return null
  }

  const { serverCertName, mqttCertName, jetstreamKey } = prep
  const {
    mode,
    isHub,
    isLeaf,
    serverPort,
    leafPort,
    clusterPort,
    mqttPort,
    httpPort,
    configMapName,
    configKey,
    template,
    jwtBundleConfigMapName,
    sysCredsSecretName
  } = authCtx
  const certName = serverCertName

  const microserviceResult = await _ensureNatsMicroservice(fog, mode, transaction)
  const microservice = microserviceResult
  let anyVolumeMappingCreated = !!(microservice && microservice._volumeMappingCreated)
  const sysAccountName = isLeaf ? NatsAuthService.leafSystemAccountName(fog) : NatsAuthService.SYSTEM_ACCOUNT_NAME
  const sysUserName = isLeaf ? NatsAuthService.leafSystemAccountUserName(fog) : NatsAuthService.sysUserNameForServer(isHub, fog)
  const sysCredPath = `${NATS_CREDS_DIR}/${slugifyName(sysAccountName)}/${slugifyName(sysUserName)}.creds`
  const env = [
    { key: 'JETSTREAM_KEY', value: jetstreamKey.jsk, valueFromSecret: `${jetstreamKey.secretName}/jsk` },
    { key: 'JETSTREAM_PREV_KEY', value: '' },
    { key: 'NATS_JWT_DIR', value: NATS_JWT_DIR },
    { key: 'NATS_JWT_MOUNT_DIR', value: NATS_JWT_MOUNT_DIR },
    { key: 'NATS_CREDS_DIR', value: NATS_CREDS_DIR },
    { key: 'NATS_SYS_USER_CRED_PATH', value: sysCredPath },
    { key: 'NATS_TLS_DIR', value: NATS_CERTS_DIR },
    { key: 'NATS_CERT_NAME', value: certName },
    { key: 'NATS_MQTT_CERT_NAME', value: mqttCertName },
    { key: 'NATS_CONF', value: `${NATS_CONFIG_DIR}/${configKey}` },
    { key: 'NATS_SERVER_PORT', value: String(serverPort) },
    { key: 'NATS_LEAF_PORT', value: String(leafPort) },
    { key: 'NATS_CLUSTER_PORT', value: String(clusterPort) },
    { key: 'NATS_MQTT_PORT', value: String(mqttPort) },
    { key: 'NATS_HTTP_PORT', value: String(httpPort) },
    { key: 'NATS_MONITOR_PORT', value: String(httpPort) },
    { key: 'NATS_JETSTREAM_STORE_DIR', value: '/home/runner/data' },
    { key: 'NATS_SERVER_MODE', value: `${mode}` }
  ]

  const instance = await NatsInstanceManager.findByFog(fog.uuid, transaction)
  let oldRoutesByInstanceId = null
  const repairsServerMesh = !isLeaf || !!(instance && !instance.isLeaf)
  const trackControllerRoutes = repairsServerMesh && _isKubernetesControlPlane()
  let oldControllerRoutes = null
  if (trackControllerRoutes) {
    oldControllerRoutes = await _getControllerManagedClusterRoutes(transaction)
  }
  if (repairsServerMesh) {
    const allServerInstances = await NatsInstanceManager.findAll({ isLeaf: false }, transaction)
    oldRoutesByInstanceId = new Map()
    for (const inst of allServerInstances || []) {
      oldRoutesByInstanceId.set(inst.id, await _computeClusterRoutesForInstance(inst, transaction))
    }
  }
  const jsStorageSizeRaw = (natsConfig && natsConfig.jsStorageSize) != null ? String(natsConfig.jsStorageSize).trim() : null
  const jsMemoryStoreSizeRaw = (natsConfig && natsConfig.jsMemoryStoreSize) != null ? String(natsConfig.jsMemoryStoreSize).trim() : null
  if (jsStorageSizeRaw !== undefined && jsStorageSizeRaw !== null && jsStorageSizeRaw !== '') {
    _normalizeJetstreamSize(jsStorageSizeRaw, DEFAULT_JS_STORAGE_SIZE)
  }
  if (jsMemoryStoreSizeRaw !== undefined && jsMemoryStoreSizeRaw !== null && jsMemoryStoreSizeRaw !== '') {
    _normalizeJetstreamSize(jsMemoryStoreSizeRaw, DEFAULT_JS_MEMORY_STORE_SIZE)
  }
  const jsStorageSize = (jsStorageSizeRaw !== undefined && jsStorageSizeRaw !== null && jsStorageSizeRaw !== '')
    ? jsStorageSizeRaw
    : (instance && (instance.jsStorageSize != null && instance.jsStorageSize !== '')) ? instance.jsStorageSize : DEFAULT_JS_STORAGE_SIZE
  const jsMemoryStoreSize = (jsMemoryStoreSizeRaw !== undefined && jsMemoryStoreSizeRaw !== null && jsMemoryStoreSizeRaw !== '')
    ? jsMemoryStoreSizeRaw
    : (instance && (instance.jsMemoryStoreSize != null && instance.jsMemoryStoreSize !== '')) ? instance.jsMemoryStoreSize : DEFAULT_JS_MEMORY_STORE_SIZE
  const instanceData = {
    iofogUuid: fog.uuid,
    isLeaf,
    isHub,
    host: fog.host,
    serverPort,
    leafPort,
    clusterPort,
    mqttPort,
    httpPort,
    configMapName,
    jwtDirMountName: natsJwtDirMount(fog),
    certSecretName: certName,
    jsStorageSize: jsStorageSize || DEFAULT_JS_STORAGE_SIZE,
    jsMemoryStoreSize: jsMemoryStoreSize || DEFAULT_JS_MEMORY_STORE_SIZE
  }
  let savedInstance = instance
  if (savedInstance) {
    await NatsInstanceManager.update({ id: savedInstance.id }, instanceData, transaction)
    savedInstance = await NatsInstanceManager.findOne({ id: savedInstance.id }, transaction)
  } else {
    savedInstance = await NatsInstanceManager.create(instanceData, transaction)
  }

  if (instance && instance.isLeaf && !savedInstance.isLeaf && microservice) {
    await _removeLeafOnlyArtifactsForFog(fog, microservice, transaction)
  }

  const defaultHub = await NatsInstanceManager.findOne({ isHub: true }, transaction)
  await _storeNatsUpstreams(savedInstance, fog, natsConfig, defaultHub, transaction)
  if (savedInstance.isLeaf && instance && !instance.isLeaf) {
    await _repairServerClusterMesh(transaction)
  }

  await _renderAndPersistNatsConfig(
    fog,
    savedInstance,
    certName,
    mqttCertName,
    configMapName,
    configKey,
    template,
    isHub,
    !savedInstance.isLeaf,
    transaction
  )

  let k8sHubPatch = null
  let k8sRollout = false
  if (trackControllerRoutes) {
    const newControllerRoutes = await _getControllerManagedClusterRoutes(transaction)
    const controllerRouteUpdate = _controllerClusterRouteUpdate(oldControllerRoutes, newControllerRoutes)
    k8sHubPatch = controllerRouteUpdate.k8sHubPatch
    k8sRollout = controllerRouteUpdate.k8sRollout
  }

  if (repairsServerMesh) {
    await _flagClusterRouteRebuilds(oldRoutesByInstanceId, transaction)
    const allServerInstancesNow = await NatsInstanceManager.findAll({ isLeaf: false }, transaction)
    const otherInstances = (allServerInstancesNow || []).filter(i => i.id !== savedInstance.id)
    if (otherInstances.length > 0) {
      const otherFogUuids = otherInstances.map((i) => i.iofogUuid).filter(Boolean)
      await ReconcileOutboxManager.enqueueNats({ reason: 'cluster-routes-changed', fogUuids: otherFogUuids }, transaction)
    }
  }

  await _ensureVolumeMount(configMapName, { configMapName }, transaction)
  await _ensureVolumeMount(natsJwtDirMount(fog), { configMapName: jwtBundleConfigMapName }, transaction)
  await _ensureVolumeMount(certName, { secretName: certName }, transaction)
  await _ensureVolumeMount(mqttCertName, { secretName: mqttCertName }, transaction)

  await VolumeMountService.linkVolumeMountEndpoint(configMapName, [fog.uuid], transaction)
  await VolumeMountService.linkVolumeMountEndpoint(natsJwtDirMount(fog), [fog.uuid], transaction)
  await VolumeMountService.linkVolumeMountEndpoint(certName, [fog.uuid], transaction)
  await VolumeMountService.linkVolumeMountEndpoint(mqttCertName, [fog.uuid], transaction)

  anyVolumeMappingCreated = (await _ensureVolumeMapping(microservice.uuid, configMapName, NATS_CONFIG_DIR, 'ro', 'volumeMount', transaction)) || anyVolumeMappingCreated
  anyVolumeMappingCreated = (await _ensureVolumeMapping(microservice.uuid, natsJwtDirMount(fog), NATS_JWT_MOUNT_DIR, 'rw', 'volumeMount', transaction)) || anyVolumeMappingCreated
  anyVolumeMappingCreated = (await _ensureVolumeMapping(microservice.uuid, certName, `${NATS_CERTS_DIR}/${certName}`, 'ro', 'volumeMount', transaction)) || anyVolumeMappingCreated
  anyVolumeMappingCreated = (await _ensureVolumeMapping(microservice.uuid, mqttCertName, `${NATS_CERTS_DIR}/${mqttCertName}`, 'ro', 'volumeMount', transaction)) || anyVolumeMappingCreated

  if (sysCredsSecretName) {
    await _ensureVolumeMount(sysCredsSecretName, { secretName: sysCredsSecretName }, transaction)
    await VolumeMountService.linkVolumeMountEndpoint(sysCredsSecretName, [fog.uuid], transaction)
    anyVolumeMappingCreated = (await _ensureVolumeMapping(microservice.uuid, sysCredsSecretName, NATS_CREDS_DIR, 'ro', 'volumeMount', transaction)) || anyVolumeMappingCreated
  } else if (isLeaf) {
    const leafSysCredsSecretName = await _getSysUserCredsSecretNameForFog(fog, false, transaction)
    if (leafSysCredsSecretName) {
      await VolumeMappingManager.delete({
        microserviceUuid: microservice.uuid,
        hostDestination: leafSysCredsSecretName,
        type: 'volumeMount'
      }, transaction)
      try {
        await VolumeMountService.unlinkVolumeMountEndpoint(leafSysCredsSecretName, [fog.uuid], transaction)
      } catch (err) {
        if (err.name !== 'NotFoundError') {
          throw err
        }
      }
    }
    await _buildLeafRemotes(fog, savedInstance, transaction)
  }

  await _replaceMicroserviceEnv(microservice.uuid, env, transaction)
  await _ensureNatsPorts(microservice.uuid, [serverPort, clusterPort, leafPort, mqttPort, httpPort], transaction, fog.uuid)

  if (anyVolumeMappingCreated) {
    await MicroserviceManager.update({ uuid: microservice.uuid }, { rebuild: true }, transaction)
  }
  await ChangeTrackingService.update(fog.uuid, ChangeTrackingService.events.microserviceList, transaction)

  return { microservice, k8sHubPatch, k8sRollout }
}

/** @deprecated Use phased ensure; kept for grep gates and direct unit tests */
async function ensureNatsForFogDbMutation (fog, natsConfig, prep, transaction) {
  const authCtx = await ensureNatsForFogAuthPrepDb(fog, natsConfig, prep, transaction)
  if (!authCtx) {
    return null
  }
  return ensureNatsForFogTopologyDb(fog, natsConfig, prep, authCtx, transaction)
}

/** @deprecated Use phased ensure; kept for grep gates and direct unit tests */
async function ensureNatsForFogDb (fog, natsConfig, transaction) {
  const prep = await ensureNatsForFogCertPrepDb(fog, natsConfig, transaction)
  if (!prep) {
    return null
  }
  return ensureNatsForFogDbMutation(fog, natsConfig, prep, transaction)
}

async function _ensureNatsForFogPhased (fog, natsConfig, { priority = PRIORITY_INTERACTIVE } = {}) {
  const mode = (natsConfig && natsConfig.mode) || 'leaf'
  if (mode === 'none') {
    return null
  }
  logger.info(`NATS ensure certPrep starting for fog ${fog.uuid}`)
  const prep = await runInTransaction(
    (transaction) => ensureNatsForFogCertPrepDb(fog, natsConfig, transaction),
    { priority, label: 'nats.ensure.certPrep' }
  )
  if (!prep) {
    return null
  }
  logger.info(`NATS ensure authPrep starting for fog ${fog.uuid}`)
  const authCtx = await runInTransaction(
    (transaction) => ensureNatsForFogAuthPrepDb(fog, natsConfig, prep, transaction),
    { priority, label: 'nats.ensure.authPrep' }
  )
  if (!authCtx) {
    return null
  }
  logger.info(`NATS ensure topology starting for fog ${fog.uuid}`)
  const result = await runInTransaction(
    (transaction) => ensureNatsForFogTopologyDb(fog, natsConfig, prep, authCtx, transaction),
    { priority, label: 'nats.ensure.topology' }
  )
  await _applyEnsureNatsK8sExternal(result && result.k8sHubPatch, result && result.k8sRollout)
  return result && result.microservice
}

async function ensureNatsForFogPhased (fog, natsConfig) {
  return _ensureNatsForFogPhased(fog, natsConfig, { priority: PRIORITY_BACKGROUND })
}

async function ensureNatsForFog (...args) {
  const fog = args[0]
  const natsConfig = args[1]
  // Parent transaction arg ignored — phased short txs (Plan 19-I-B / R131)
  return _ensureNatsForFogPhased(fog, natsConfig, { priority: PRIORITY_INTERACTIVE })
}

async function cleanupNatsForFogDb (fog, transaction) {
  const natsInstance = await NatsInstanceManager.findByFog(fog.uuid, transaction)
  const mountNames = [
    natsConfigMapName(fog),
    natsJwtDirMount(fog),
    natsLeafCredsConfigMap(fog),
    natsServerCertName(fog),
    natsLocalMQTTCertName(fog)
  ]
  let sysCredsSecretName = null
  if (natsInstance && !natsInstance.isLeaf) {
    sysCredsSecretName = await _getSysUserCredsSecretNameForFog(fog, !!natsInstance.isHub, transaction)
    if (sysCredsSecretName) {
      mountNames.push(sysCredsSecretName)
    }
  }
  const configMapNames = [
    natsConfigMapName(fog),
    ...(natsInstance && natsInstance.isLeaf ? [natsJwtBundleConfigMap(fog)] : []),
    natsLeafCredsConfigMap(fog),
    natsServerConfigMap(fog),
    natsLeafConfigMap(fog)
  ]
  const secretNames = [
    natsServerCertName(fog),
    natsLocalMQTTCertName(fog),
    natsJetstreamKeySecretName(fog)
  ]
  if (sysCredsSecretName) {
    secretNames.push(sysCredsSecretName)
  }
  if (natsInstance && natsInstance.isLeaf) {
    const leafArtifacts = await NatsAuthService.getLeafSystemArtifactSecretNames(fog, transaction)
    if (leafArtifacts) {
      if (leafArtifacts.credsSecretName) {
        mountNames.push(leafArtifacts.credsSecretName)
        secretNames.push(leafArtifacts.credsSecretName)
      }
      if (leafArtifacts.seedSecretName) {
        secretNames.push(leafArtifacts.seedSecretName)
      }
    }
  }

  logger.info(`Cleaning up NATS artifacts for fog ${fog.uuid}`)
  const wasLeaf = !!(natsInstance && natsInstance.isLeaf)
  const wasServer = !!(natsInstance && !natsInstance.isLeaf)
  const wasHub = !!(natsInstance && natsInstance.isHub)
  let oldServerRoutesById = null
  if (wasServer) {
    oldServerRoutesById = new Map()
    const servers = await NatsInstanceManager.findAll({ isLeaf: false }, transaction) || []
    for (const server of servers) {
      if (server.id === natsInstance.id) {
        continue
      }
      oldServerRoutesById.set(server.id, await _computeClusterRoutesForInstance(server, transaction))
    }
  }
  let k8sCleanup = null
  if (natsInstance) {
    await NatsConnectionManager.delete({ sourceNats: natsInstance.id }, transaction)
    await NatsConnectionManager.delete({ destNats: natsInstance.id }, transaction)
    await NatsInstanceManager.delete({ id: natsInstance.id }, transaction)
    if (oldServerRoutesById) {
      await _flagClusterRouteRebuilds(oldServerRoutesById, transaction)
    }
    if (_isKubernetesControlPlane() && !natsInstance.isLeaf) {
      k8sCleanup = {
        desiredControllerRoutes: await _getControllerManagedClusterRoutes(transaction),
        rollout: true
      }
    }
    if (!natsInstance.isLeaf) {
      const remainingServers = await NatsInstanceManager.findAll({ isLeaf: false }, transaction)
      if (remainingServers && remainingServers.length > 0) {
        const remainingFogUuids = remainingServers.map((s) => s.iofogUuid).filter(Boolean)
        await ReconcileOutboxManager.enqueueNats({ reason: 'server-deleted', fogUuids: remainingFogUuids }, transaction)
      }
    }
  }

  const fogMicroservices = await MicroserviceManager.findAll({ iofogUuid: fog.uuid }, transaction)
  for (const microservice of fogMicroservices) {
    for (const mountName of mountNames) {
      await VolumeMappingManager.delete({
        microserviceUuid: microservice.uuid,
        hostDestination: mountName,
        type: 'volumeMount'
      }, transaction)
    }
  }

  for (const mountName of mountNames) {
    try {
      await VolumeMountService.unlinkVolumeMountEndpoint(mountName, [fog.uuid], transaction)
    } catch (error) {
      if (error.name !== 'NotFoundError') {
        throw error
      }
    }

    try {
      const linkedFogs = await VolumeMountService.findVolumeMountedFogNodes(mountName, transaction)
      if (!linkedFogs || linkedFogs.length === 0) {
        await VolumeMountService.deleteVolumeMountEndpoint(mountName, transaction)
      }
    } catch (error) {
      if (error.name !== 'NotFoundError') {
        throw error
      }
    }
  }

  for (const configMapName of configMapNames) {
    try {
      await ConfigMapService.deleteConfigMapEndpoint(configMapName, transaction)
    } catch (error) {
      if (error.name !== 'NotFoundError') {
        throw error
      }
    }
  }

  for (const secretName of secretNames) {
    try {
      await SecretService.deleteSecretEndpoint(secretName, transaction)
    } catch (error) {
      if (error.name !== 'NotFoundError') {
        throw error
      }
    }
  }

  if (wasLeaf) {
    await NatsAuthService.deleteLeafSystemArtifactsForFog(fog, transaction)
  }
  if (wasServer) {
    await NatsAuthService.deleteServerSysUserForFog(fog, wasHub, transaction)
  }

  return { k8sCleanup }
}

async function _cleanupNatsForFogPhased (fog, { priority = PRIORITY_INTERACTIVE } = {}) {
  const result = await runInTransaction(
    (transaction) => cleanupNatsForFogDb(fog, transaction),
    { priority, label: 'nats.cleanupForFog' }
  )
  await _applyCleanupNatsK8sExternal(result.k8sCleanup)
}

async function cleanupNatsForFogPhased (fog) {
  return _cleanupNatsForFogPhased(fog, { priority: PRIORITY_BACKGROUND })
}

async function cleanupNatsForFog (...args) {
  const fog = args[0]
  const parentTx = _resolveParentTransaction(args[1], args.length > 1)
  if (parentTx) {
    const result = await cleanupNatsForFogDb(fog, parentTx)
    _scheduleK8sAfterCommit(parentTx, () => _applyCleanupNatsK8sExternal(result && result.k8sCleanup))
    return result
  }
  // No parent transaction — short tx + post-tx K8s (Plan 19-I-B / R131)
  return _cleanupNatsForFogPhased(fog, { priority: PRIORITY_INTERACTIVE })
}

async function _addAncestorLeafFogs (startInstance, out, transaction) {
  const seen = new Set()
  const queue = []
  if (startInstance && startInstance.id != null) {
    seen.add(startInstance.id)
    queue.push(startInstance)
  }
  while (queue.length > 0) {
    const current = queue.shift()
    const upstreams = await NatsConnectionManager.findAllWithNats({ sourceNats: current.id }, transaction) || []
    for (const connection of upstreams) {
      const dest = connection && connection.dest
      if (!dest || dest.id == null || !dest.isLeaf || !dest.iofogUuid) {
        continue
      }
      out.add(dest.iofogUuid)
      if (!seen.has(dest.id)) {
        seen.add(dest.id)
        queue.push(dest)
      }
    }
  }
}

async function _getAffectedFogUuidsForApplication (applicationId, natsInstanceByFog, microservicesByFog, transaction, seedFogUuids) {
  const out = new Set()
  for (const [fogUuid, ni] of natsInstanceByFog) {
    if (ni && !ni.isLeaf) out.add(fogUuid)
  }
  const fogUuidsWithApp = new Set()
  for (const uuid of seedFogUuids || []) {
    if (uuid) fogUuidsWithApp.add(uuid)
  }
  for (const [fogUuid, msList] of microservicesByFog || []) {
    if (!fogUuid || !msList.some(ms => ms.applicationId === applicationId)) continue
    fogUuidsWithApp.add(fogUuid)
  }
  if (applicationId != null) {
    const rows = await MicroserviceManager.findAll({ applicationId }, transaction) || []
    for (const ms of rows) {
      if (ms && ms.iofogUuid) fogUuidsWithApp.add(ms.iofogUuid)
    }
  }
  const leavesRunningApp = []
  const seenLeafIds = new Set()
  for (const fogUuid of fogUuidsWithApp) {
    out.add(fogUuid)
    const ni = natsInstanceByFog.get(fogUuid)
    if (ni && ni.isLeaf && ni.id != null && !seenLeafIds.has(ni.id)) {
      seenLeafIds.add(ni.id)
      leavesRunningApp.push(ni)
    }
  }
  for (const ni of leavesRunningApp) {
    await _addAncestorLeafFogs(ni, out, transaction)
  }
  return out
}

function _getAffectedFogUuidsForAccountRule (accountRuleId, natsInstanceByFog, microservicesByFog, applicationsWithNatsById, defaultAccountRuleId) {
  const appIds = []
  for (const [appId, app] of applicationsWithNatsById) {
    if (app.natsRuleId === accountRuleId) {
      appIds.push(appId)
    } else if (defaultAccountRuleId && accountRuleId === defaultAccountRuleId && app.natsRuleId == null && app.natsAccess) {
      appIds.push(appId)
    }
  }
  const out = new Set()
  for (const [fogUuid, ni] of natsInstanceByFog) {
    if (!ni.isLeaf) out.add(fogUuid)
  }
  for (const [fogUuid, msList] of microservicesByFog) {
    if (msList.some(ms => appIds.includes(ms.applicationId))) out.add(fogUuid)
  }
  return out
}

async function _getAffectedFogUuidsForUserRule (userRuleId, natsInstanceByFog, transaction) {
  const out = new Set()
  for (const [fogUuid, ni] of natsInstanceByFog) {
    if (!ni.isLeaf) out.add(fogUuid)
  }
  const userRule = await NatsUserRuleManager.findOne({ id: userRuleId }, transaction)
  let microservicesWithRule = await MicroserviceManager.findAll({ natsRuleId: userRuleId }, transaction)
  if (userRule && userRule.name === NatsSystemRules.MICROSERVICE_USER_RULE_NAME) {
    const defaultRuleMicroservices = await MicroserviceManager.findAll({ natsAccess: true, natsRuleId: null }, transaction)
    const seenMsUuids = new Set((microservicesWithRule || []).map((ms) => ms.uuid))
    microservicesWithRule = [...(microservicesWithRule || [])]
    for (const ms of defaultRuleMicroservices || []) {
      if (!seenMsUuids.has(ms.uuid)) {
        microservicesWithRule.push(ms)
        seenMsUuids.add(ms.uuid)
      }
    }
  }
  for (const ms of microservicesWithRule || []) {
    if (ms.iofogUuid) out.add(ms.iofogUuid)
  }
  const natsUserEntity = NatsUserManager.getEntity()
  if (natsUserEntity.rawAttributes && natsUserEntity.rawAttributes.natsUserRuleId) {
    const usersWithRule = await NatsUserManager.findAll({ natsUserRuleId: userRuleId }, transaction)
    for (const u of usersWithRule || []) {
      if (u.microserviceUuid) {
        const ms = await MicroserviceManager.findOne({ uuid: u.microserviceUuid }, transaction)
        if (ms && ms.iofogUuid) out.add(ms.iofogUuid)
      }
    }
  }
  return out
}

async function _reconcileResolverArtifactsOnceDb (options = {}, transaction) {
  const NatsAuthServiceRuntime = require('./nats-auth-service')

  const fogs = await FogManager.findAll({}, transaction)
  const applicationsWithNats = await ApplicationManager.findAll({ natsAccess: true }, transaction)
  const appIdsFromNatsApps = (applicationsWithNats || []).map((a) => a.id)
  const applicationsWithNatsById = new Map((applicationsWithNats || []).map((a) => [a.id, a]))

  const natsInstances = await NatsInstanceManager.findAll({}, transaction)
  const natsInstanceByFog = new Map()
  for (const ni of natsInstances || []) {
    if (ni.iofogUuid) {
      natsInstanceByFog.set(ni.iofogUuid, ni)
    }
  }

  const microservices = appIdsFromNatsApps.length > 0
    ? await MicroserviceManager.findAll({ applicationId: { [Op.in]: appIdsFromNatsApps } }, transaction)
    : []
  const microservicesByFog = new Map()
  for (const ms of microservices) {
    if (ms.iofogUuid) {
      if (!microservicesByFog.has(ms.iofogUuid)) {
        microservicesByFog.set(ms.iofogUuid, [])
      }
      microservicesByFog.get(ms.iofogUuid).push(ms)
    }
  }

  let candidateFogs
  const fogFilter = Array.isArray(options.fogUuids) && options.fogUuids.length > 0 ? new Set(options.fogUuids) : null
  const reason = options.reason || 'auth-mutation'
  const defaultAccountRule = await NatsAccountRuleManager.findOne({
    name: NatsSystemRules.APPLICATION_ACCOUNT_RULE_NAME
  }, transaction)
  const defaultAccountRuleId = defaultAccountRule ? defaultAccountRule.id : null
  if (fogFilter) {
    candidateFogs = fogs.filter((fog) => fogFilter.has(fog.uuid))
  } else if ((reason === 'account-created' || reason === 'account-deleted') && options.applicationId != null) {
    const affected = await _getAffectedFogUuidsForApplication(
      options.applicationId,
      natsInstanceByFog,
      microservicesByFog,
      transaction,
      options.fogUuids
    )
    candidateFogs = fogs.filter((f) => affected.has(f.uuid))
  } else if (reason === 'account-rule-updated' && options.accountRuleId != null) {
    const affected = _getAffectedFogUuidsForAccountRule(
      options.accountRuleId,
      natsInstanceByFog,
      microservicesByFog,
      applicationsWithNatsById,
      defaultAccountRuleId
    )
    candidateFogs = fogs.filter((f) => affected.has(f.uuid))
  } else if (reason === 'user-rule-updated' && options.userRuleId != null) {
    const affected = await _getAffectedFogUuidsForUserRule(options.userRuleId, natsInstanceByFog, transaction)
    candidateFogs = fogs.filter((f) => affected.has(f.uuid))
  } else if (reason === 'system-account-created') {
    candidateFogs = fogs.filter((f) => {
      const ni = natsInstanceByFog.get(f.uuid)
      return ni && !ni.isLeaf
    })
  } else {
    candidateFogs = fogs
  }
  logger.info(`Reconciling NATS resolver artifacts for ${candidateFogs.length} fog(s)`)

  const skipReissueForAccountDeleted = (reason === 'account-deleted')
  const candidateFogUuids = candidateFogs.map((f) => f.uuid)

  const natsAccounts = appIdsFromNatsApps.length > 0
    ? await NatsAccountManager.findAll({ applicationId: { [Op.in]: appIdsFromNatsApps } }, transaction)
    : []
  const accountByAppId = new Map((natsAccounts || []).map((a) => [a.applicationId, a]))

  const reconcileTriggerOptions = { triggerReconcile: false }
  await NatsAuthServiceRuntime.ensureSystemAccount(transaction, reconcileTriggerOptions)
  if (config.getBoolean('nats.enabled', false)) {
    const hubInstance = (natsInstances || []).find((ni) => ni.isHub)
    if (hubInstance) {
      await NatsAuthServiceRuntime.ensureControllerNatsAccount(transaction, reconcileTriggerOptions)
    }
  }
  const systemAccount = await NatsAccountManager.findOne({ isSystem: true }, transaction)

  const systemNatsMicroservices = candidateFogUuids.length > 0
    ? await MicroserviceManager.findAll({
      name: getSystemMicroserviceName('nats'),
      iofogUuid: { [Op.in]: candidateFogUuids }
    }, transaction)
    : []
  const systemNatsMicroserviceByFog = new Map((systemNatsMicroservices || []).map((m) => [m.iofogUuid, m]))

  const maps = {
    applicationsWithNatsById,
    accountByAppId,
    systemAccount,
    microservicesByFog
  }

  const fullServerJwtBundle = await _buildHubJwtBundle(transaction)
  await _ensureJwtBundleConfigMap(K8S_NATS_JWT_BUNDLE_CONFIG_MAP, fullServerJwtBundle, transaction)

  for (const fog of candidateFogs) {
    const natsMicroservice = systemNatsMicroserviceByFog.get(fog.uuid)
    if (natsMicroservice) {
      fog.natsMicroserviceUuid = natsMicroservice.uuid
    }

    const fogMicroservices = microservicesByFog.get(fog.uuid) || []
    if (!skipReissueForAccountDeleted) {
      const affectedAppIds = new Set()
      for (const microservice of fogMicroservices) {
        if (!microservice.natsAccess || !microservice.applicationId) continue
        const app = applicationsWithNatsById.get(microservice.applicationId)
        if (!app || !app.natsAccess) continue
        affectedAppIds.add(microservice.applicationId)
        await NatsAuthServiceRuntime.reissueUserForMicroservice(microservice.uuid, transaction, reconcileTriggerOptions)
      }
      if (affectedAppIds.size > 0) {
        const refreshedAccounts = await NatsAccountManager.findAll({
          applicationId: { [Op.in]: [...affectedAppIds] }
        }, transaction)
        for (const account of refreshedAccounts || []) {
          accountByAppId.set(account.applicationId, account)
        }
      }
    }

    const natsInstance = natsInstanceByFog.get(fog.uuid)
    if (!natsInstance) {
      continue
    }
    try {
      const isHub = !!natsInstance.isHub
      const isServerMode = !natsInstance.isLeaf
      if (natsInstance.isLeaf) {
        const leafJwtBundle = await _buildJwtBundleFromMaps(fog, true, maps, transaction)
        const bundleChanged = await _ensureJwtBundleConfigMap(natsJwtBundleConfigMap(fog), leafJwtBundle, transaction)
        await _noteLeafConfigMapChange(fog, bundleChanged, transaction)
      } else {
        await _ensureVolumeMount(natsJwtDirMount(fog), { configMapName: K8S_NATS_JWT_BUNDLE_CONFIG_MAP }, transaction)
        await VolumeMountService.linkVolumeMountEndpoint(natsJwtDirMount(fog), [fog.uuid], transaction)
        if (fog.natsMicroserviceUuid) {
          await _ensureVolumeMapping(fog.natsMicroserviceUuid, natsJwtDirMount(fog), NATS_JWT_MOUNT_DIR, 'rw', 'volumeMount', transaction)
        }
      }
      if (natsInstance.isLeaf && fog.natsMicroserviceUuid) {
        await _buildLeafRemotes(fog, natsInstance, transaction)
      }

      const certName = natsInstance.certSecretName || natsServerCertName(fog)
      const mqttCertName = natsLocalMQTTCertName(fog)
      const configMapName = natsInstance.configMapName || natsConfigMapName(fog)
      const configKey = NATS_CONFIG_KEY
      const template = isServerMode ? readTemplate('server.conf') : readTemplate('leaf.conf')
      await _renderAndPersistNatsConfig(
        fog,
        natsInstance,
        certName,
        mqttCertName,
        configMapName,
        configKey,
        template,
        isHub,
        isServerMode,
        transaction
      )
      if (isServerMode && (reason === 'server-deleted' || reason === 'cluster-routes-changed') && fog.natsMicroserviceUuid) {
        await MicroserviceManager.update({ uuid: fog.natsMicroserviceUuid }, { rebuild: true }, transaction)
        await ChangeTrackingService.update(fog.uuid, ChangeTrackingService.events.microserviceList, transaction)
      }
      if (isHub && fog.natsMicroserviceUuid) {
        const { user: hubSysUser } = await NatsAuthServiceRuntime.ensureSysUserForServer({ isHub: true }, transaction)
        const credsSecretName = hubSysUser.credsSecretName
        await _ensureVolumeMount(credsSecretName, { secretName: credsSecretName }, transaction)
        await VolumeMountService.linkVolumeMountEndpoint(credsSecretName, [fog.uuid], transaction)
        await _ensureVolumeMapping(fog.natsMicroserviceUuid, credsSecretName, NATS_CREDS_DIR, 'ro', 'volumeMount', transaction)
      }
    } catch (error) {
      logger.error(`Failed to reconcile NATS artifacts for fog ${fog.uuid}: ${error.message}`)
    }
  }

  const operator = await NatsOperatorManager.findOne({}, transaction)
  return {
    fullServerJwtBundle: _isKubernetesControlPlane() ? fullServerJwtBundle : null,
    hubOperatorJwt: _isKubernetesControlPlane() && operator ? operator.jwt : null
  }
}

const REASON_VALUES = ['auth-mutation', 'account-created', 'account-deleted', 'account-rule-updated', 'user-rule-updated', 'server-deleted', 'cluster-routes-changed', 'system-account-created', 'leaf-upstream-changed']

async function _computeAffectedFogUuidsForEnqueue (options, transaction) {
  const reason = options.reason || 'auth-mutation'
  const fogs = await FogManager.findAll({}, transaction)
  const applicationsWithNats = await ApplicationManager.findAll({ natsAccess: true }, transaction)
  const appIdsFromNatsApps = (applicationsWithNats || []).map((a) => a.id)
  const applicationsWithNatsById = new Map((applicationsWithNats || []).map((a) => [a.id, a]))
  const natsInstances = await NatsInstanceManager.findAll({}, transaction)
  const natsInstanceByFog = new Map()
  for (const ni of natsInstances || []) {
    if (ni.iofogUuid) natsInstanceByFog.set(ni.iofogUuid, ni)
  }
  const microservices = appIdsFromNatsApps.length > 0
    ? await MicroserviceManager.findAll({ applicationId: { [Op.in]: appIdsFromNatsApps } }, transaction)
    : []
  const microservicesByFog = new Map()
  for (const ms of microservices) {
    if (ms.iofogUuid) {
      if (!microservicesByFog.has(ms.iofogUuid)) microservicesByFog.set(ms.iofogUuid, [])
      microservicesByFog.get(ms.iofogUuid).push(ms)
    }
  }
  const fogUuids = fogs.map((f) => f.uuid)
  const defaultAccountRule = await NatsAccountRuleManager.findOne({
    name: NatsSystemRules.APPLICATION_ACCOUNT_RULE_NAME
  }, transaction)
  const defaultAccountRuleId = defaultAccountRule ? defaultAccountRule.id : null
  if (reason === 'server-deleted' || reason === 'cluster-routes-changed') {
    return []
  }
  if (reason === 'auth-mutation') {
    return fogUuids
  }
  if (reason === 'system-account-created') {
    const serverFogUuids = fogUuids.filter((uuid) => {
      const ni = natsInstanceByFog.get(uuid)
      return ni && !ni.isLeaf
    })
    return serverFogUuids
  }
  if ((reason === 'account-created' || reason === 'account-deleted') && options.applicationId != null) {
    const affected = await _getAffectedFogUuidsForApplication(
      options.applicationId,
      natsInstanceByFog,
      microservicesByFog,
      transaction,
      options.fogUuids
    )
    return fogUuids.filter((u) => affected.has(u))
  }
  if (reason === 'account-rule-updated' && options.accountRuleId != null) {
    const affected = _getAffectedFogUuidsForAccountRule(
      options.accountRuleId,
      natsInstanceByFog,
      microservicesByFog,
      applicationsWithNatsById,
      defaultAccountRuleId
    )
    return fogUuids.filter((u) => affected.has(u))
  }
  if (reason === 'user-rule-updated' && options.userRuleId != null) {
    const affected = await _getAffectedFogUuidsForUserRule(options.userRuleId, natsInstanceByFog, transaction)
    return fogUuids.filter((u) => affected.has(u))
  }
  return fogUuids
}

async function _collectPendingAccountFogUuids (scope, transaction) {
  const rows = await NatsReconcileTaskManager.findAll({
    reason: scope.reason,
    applicationId: scope.applicationId,
    accountRuleId: scope.accountRuleId,
    userRuleId: scope.userRuleId,
    status: 'pending'
  }, transaction) || []
  const seeds = []
  for (const row of rows) {
    const listed = row && row.fogUuids ? String(row.fogUuids).split(',') : []
    for (const uuid of listed) {
      const trimmed = uuid.trim()
      if (trimmed) seeds.push(trimmed)
    }
  }
  return seeds
}

async function _expandAccountFogUuids (applicationId, seedFogUuids, transaction) {
  const fogs = await FogManager.findAll({}, transaction) || []
  const natsInstances = await NatsInstanceManager.findAll({}, transaction) || []
  const natsInstanceByFog = new Map()
  for (const ni of natsInstances) {
    if (ni.iofogUuid) natsInstanceByFog.set(ni.iofogUuid, ni)
  }
  const affected = await _getAffectedFogUuidsForApplication(
    applicationId,
    natsInstanceByFog,
    new Map(),
    transaction,
    seedFogUuids
  )
  const known = new Set(fogs.map((fog) => fog.uuid))
  return [...affected].filter((uuid) => known.has(uuid))
}

function _chunkFogUuids (fogUuids, chunkSize) {
  const chunks = []
  for (let i = 0; i < fogUuids.length; i += chunkSize) {
    chunks.push(fogUuids.slice(i, i + chunkSize))
  }
  return chunks.length ? chunks : [[]]
}

async function enqueueReconcileTask (options = {}, transaction) {
  const reason = REASON_VALUES.includes(options.reason) ? options.reason : 'auth-mutation'
  const applicationId = options.applicationId != null ? options.applicationId : null
  const accountRuleId = options.accountRuleId != null ? options.accountRuleId : null
  const userRuleId = options.userRuleId != null ? options.userRuleId : null
  const scope = { reason, applicationId, accountRuleId, userRuleId }

  let affectedFogUuids
  if ((reason === 'account-created' || reason === 'account-deleted') && applicationId != null) {
    const seeds = []
    if (Array.isArray(options.fogUuids)) {
      for (const uuid of options.fogUuids) {
        if (uuid) seeds.push(uuid)
      }
    }
    const pendingSeeds = await _collectPendingAccountFogUuids(scope, transaction)
    affectedFogUuids = await _expandAccountFogUuids(applicationId, seeds.concat(pendingSeeds), transaction)
  } else if (Array.isArray(options.fogUuids) && options.fogUuids.length > 0) {
    affectedFogUuids = options.fogUuids
  } else {
    affectedFogUuids = await _computeAffectedFogUuidsForEnqueue({ ...options, reason }, transaction)
  }
  const chunkSize = Math.max(1, config.get('settings.natsReconcileChunkSize', 1))
  const chunks = _chunkFogUuids(affectedFogUuids, chunkSize)

  const Entity = NatsReconcileTaskManager.getEntity()
  await Entity.destroy({
    where: {
      reason: scope.reason,
      applicationId: scope.applicationId,
      accountRuleId: scope.accountRuleId,
      userRuleId: scope.userRuleId,
      status: { [Op.in]: ['pending', 'in_progress'] }
    },
    transaction
  })

  for (const chunk of chunks) {
    await NatsReconcileTaskManager.create({
      reason: scope.reason,
      applicationId: scope.applicationId,
      accountRuleId: scope.accountRuleId,
      userRuleId: scope.userRuleId,
      fogUuids: chunk.join(','),
      status: 'pending'
    }, transaction)
  }
}

async function claimNextTask (controllerUuid, stalenessSeconds) {
  return NatsReconcileTaskManager.claimNext(controllerUuid, stalenessSeconds)
}

async function _reconcileResolverArtifactsDbLoop (options, transaction) {
  let fullServerJwtBundle = null
  let hubOperatorJwt = null
  do {
    natsReconcilePending = false
    const result = await _reconcileResolverArtifactsOnceDb(options, transaction)
    if (result && result.fullServerJwtBundle) {
      fullServerJwtBundle = result.fullServerJwtBundle
    }
    if (result && result.hubOperatorJwt) {
      hubOperatorJwt = result.hubOperatorJwt
    }
  } while (natsReconcilePending)
  return { fullServerJwtBundle, hubOperatorJwt }
}

async function reconcileResolverArtifacts (...args) {
  if (natsReconcileRunning) {
    natsReconcilePending = true
    return { scheduled: true }
  }

  const options = args[0] || {}
  const maybeTransaction = args.length > 1 ? args[args.length - 1] : undefined
  const parentTx = _resolveParentTransaction(maybeTransaction, args.length > 1)

  natsReconcileRunning = true
  try {
    if (parentTx) {
      const result = await _reconcileResolverArtifactsDbLoop(options, parentTx)
      if (result.fullServerJwtBundle || result.hubOperatorJwt) {
        _scheduleK8sAfterCommit(parentTx, () => _applyK8sHubAuthExternal(result))
      }
      return { scheduled: false }
    }

    const result = await runInTransaction(
      (transaction) => _reconcileResolverArtifactsDbLoop(options, transaction),
      { priority: PRIORITY_BACKGROUND, label: 'nats.reconcileResolverArtifacts' }
    )
    await _applyK8sHubAuthExternal(result)
    return { scheduled: false }
  } finally {
    natsReconcileRunning = false
  }
}

function isReconcileRunning () {
  return natsReconcileRunning
}

function setReconcilePending () {
  natsReconcilePending = true
}

function scheduleResolverArtifactsReconcile (options = {}) {
  if (natsReconcileRunning) {
    natsReconcilePending = true
    return { scheduled: true }
  }
  if (natsReconcileScheduled) {
    natsReconcilePending = true
    return { scheduled: true }
  }
  natsReconcileScheduled = true
  setImmediate(async () => {
    natsReconcileScheduled = false
    try {
      await module.exports.reconcileResolverArtifacts(options)
    } catch (error) {
      logger.error(`Background NATS reconcile failed: ${error.message}`)
    }
  })
  return { scheduled: true }
}

function scheduleEnsureNatsK8sAfterCommit (transaction, k8sHubPatch, k8sRollout) {
  _scheduleK8sAfterCommit(transaction, () => _applyEnsureNatsK8sExternal(k8sHubPatch, k8sRollout))
}

function normalizeJetstreamSize (value, defaultValue) {
  return _normalizeJetstreamSize(value, defaultValue)
}

module.exports = {
  ensureNatsForFog,
  ensureNatsForFogPhased,
  ensureNatsForFogDb,
  ensureNatsForFogCertPrepDb,
  ensureNatsForFogAuthPrepDb,
  ensureNatsForFogTopologyDb,
  ensureNatsForFogDbMutation,
  scheduleEnsureNatsK8sAfterCommit,
  reconcileResolverArtifacts,
  scheduleResolverArtifactsReconcile,
  enqueueReconcileTask: TransactionDecorator.generateTransaction(enqueueReconcileTask),
  claimNextTask,
  cleanupNatsForFog,
  cleanupNatsForFogPhased,
  cleanupNatsForFogDb,
  ensureLeafCredsForFog: TransactionDecorator.generateTransaction(ensureLeafCredsForFog),
  isReconcileRunning,
  setReconcilePending,
  normalizeJetstreamSize,
  mergeK8sHubClusterRoutes,
  _ensureConfigMap,
  _repairServerClusterMesh,
  _computeClusterRoutesForInstance,
  _serverConfigTemplate,
  _clusterConfigRequiresRebuild,
  _controllerClusterRouteUpdate,
  _replaceOperatorJwtLine,
  _validateAndReturnUpstreamNats,
  _replaceLeafUpstreamConnections,
  _storeNatsUpstreams,
  _computeLeafRemotesForInstance,
  _renderAndPersistNatsConfig,
  _buildJwtBundle,
  _buildHubJwtBundle,
  _ensureJwtBundleConfigMap,
  _patchK8sJwtBundleExternal,
  _buildLeafCredsConfigMap,
  _getAffectedFogUuidsForApplication
}
