const config = require('../config')
// const Sequelize = require('sequelize')
const moment = require('moment')
// const Op = Sequelize.Op
const logger = require('../logger')

const TransactionDecorator = require('../decorators/transaction-decorator')
const FogProvisionKeyManager = require('../data/managers/iofog-provision-key-manager')
const NatsInstanceManager = require('../data/managers/nats-instance-manager')
const ReconcileOutboxManager = require('../data/managers/reconcile-outbox-manager')
const FogManager = require('../data/managers/iofog-manager')
const FogPlatformStatusManager = require('../data/managers/fog-platform-status-manager')
const FogKeyService = require('../services/iofog-key-service')
const ChangeTrackingService = require('./change-tracking-service')
const FogVersionCommandManager = require('../data/managers/iofog-version-command-manager')
const { refreshProvisionKeyForFog } = require('./iofog-service')
const RegistryManager = require('../data/managers/registry-manager')
const { toAgentRegistry } = require('./registry-service')
const MicroserviceStatusManager = require('../data/managers/microservice-status-manager')
const MicroserviceExecStatusManager = require('../data/managers/microservice-exec-status-manager')
const { microserviceState, microserviceExecState } = require('../enums/microservice-state')
const FogStates = require('../enums/fog-state')
const Validator = require('../schemas')
const Errors = require('../helpers/errors')
const AppHelper = require('../helpers/app-helper')
const ErrorMessages = require('../helpers/error-messages')
const TunnelManager = require('../data/managers/tunnel-manager')
const MicroserviceManager = require('../data/managers/microservice-manager')
const MicroserviceService = require('../services/microservices-service')
const ApplicationManager = require('../data/managers/application-manager')
const constants = require('../helpers/constants')
const CatalogContainer = require('../helpers/microservice-container-catalog')
const {
  applyCrashExtras,
  applyImagePullStatus,
  applyRuntimeMetrics,
  coerceRuntimeMetric,
  zeroRuntimeMetrics
} = require('../helpers/microservice-runtime-metrics')
const SecretManager = require('../data/managers/secret-manager')
const ConfigMapManager = require('../data/managers/config-map-manager')
const MicroserviceLogStatusManager = require('../data/managers/microservice-log-status-manager')
const MicroserviceExecSessionManager = require('../data/managers/microservice-exec-session-manager')
const FogLogStatusManager = require('../data/managers/fog-log-status-manager')
const RbacRoleManager = require('../data/managers/rbac-role-manager')

const AGENT_LAST_STATUS_SKEW_MS = 5 * 60 * 1000

const CHANGE_TRACKING_DEFAULT = {}
const CHANGE_TRACKING_KEYS = [
  'config',
  'version',
  'reboot',
  'deleteNode',
  'microserviceList',
  'microserviceConfig',
  'registries',
  'tunnel',
  'prune',
  'routerChanged',
  'volumeMounts',
  'execSessions',
  'microserviceLogs',
  'fogLogs',
  'models',
  'runtimeClasses',
  'microserviceModels',
  'knowledge',
  'microserviceKnowledge'
]
for (const key of CHANGE_TRACKING_KEYS) {
  CHANGE_TRACKING_DEFAULT[key] = false
}

function _stringifyStatusField (value) {
  if (value == null) {
    return undefined
  }
  return typeof value === 'string' ? value : JSON.stringify(value)
}

const agentProvision = async function (provisionData, transaction) {
  await Validator.validate(provisionData, Validator.schemas.agentProvision)

  const namespace = process.env.CONTROLLER_NAMESPACE || config.get('app.namespace', 'iofog')

  const provision = await FogProvisionKeyManager.findOne({
    provisionKey: provisionData.key
  }, transaction)

  if (!provision) {
    throw new Errors.NotFoundError(ErrorMessages.INVALID_PROVISIONING_KEY)
  }

  const currentTime = new Date()
  if (provision.expirationTime < currentTime) {
    throw new Errors.AuthenticationError(ErrorMessages.EXPIRED_PROVISION_KEY)
  }

  const fog = await FogManager.findOne({
    uuid: provision.iofogUuid
  }, transaction)

  if (!fog) {
    throw new Errors.NotFoundError(ErrorMessages.INVALID_IOFOG_UUID)
  }

  await _checkMicroservicesFogType(fog, provisionData.type, transaction)

  // Generate Ed25519 key pair
  const keyPair = await FogKeyService.generateKeyPair(transaction)

  // Store the public key
  await FogKeyService.storePublicKey(fog.uuid, keyPair.publicKey, transaction)

  const provisionUpdate = {
    archId: provisionData.type
  }
  if (provisionData.engine) {
    provisionUpdate.containerEngine = provisionData.engine
  }

  await FogManager.update({
    uuid: fog.uuid
  }, provisionUpdate, transaction)

  await FogProvisionKeyManager.delete({
    provisionKey: provisionData.key
  }, transaction)

  await ChangeTrackingService.update(fog.uuid, ChangeTrackingService.events.volumeMounts, transaction)
  await ChangeTrackingService.update(fog.uuid, ChangeTrackingService.events.registries, transaction)
  await ChangeTrackingService.update(fog.uuid, ChangeTrackingService.events.microserviceFull, transaction)

  return {
    uuid: fog.uuid,
    privateKey: keyPair.privateKey,
    namespace
  }
}

const agentDeprovision = async function (deprovisionData, fog, transaction) {
  await Validator.validate(deprovisionData, Validator.schemas.agentDeprovision)

  await MicroserviceStatusManager.update(
    { microserviceUuid: deprovisionData.microserviceUuids },
    { status: microserviceState.DELETING },
    transaction
  )

  await MicroserviceExecStatusManager.update(
    { microserviceUuid: deprovisionData.microserviceUuids },
    { status: microserviceExecState.INACTIVE },
    transaction
  )

  await _invalidateFogNode(fog, transaction)

  // Delete the public key
  await FogKeyService.deletePublicKey(fog.uuid, transaction)
}

const _invalidateFogNode = async function (fog, transaction) {
  const where = { uuid: fog.uuid }
  const data = { daemonStatus: FogStates.DEPROVISIONED, ipAddress: '0.0.0.0', ipAddressExternal: '0.0.0.0' }
  await FogManager.update(where, data, transaction)
  const updatedFog = Object.assign({}, fog)
  updatedFog.daemonStatus = FogStates.DEPROVISIONED
  updatedFog.ipAddress = '0.0.0.0'
  updatedFog.ipAddressExternal = '0.0.0.0'
  return updatedFog
}

const getAgentConfig = async function (fog, transaction) {
  const fogData = await FogManager.findOne({
    uuid: fog.uuid
  }, transaction)
  const resp = {
    networkInterface: fogData.networkInterface,
    containerEngineUrl: fogData.containerEngineUrl,
    diskLimit: fogData.diskLimit,
    diskDirectory: fogData.diskDirectory,
    memoryLimit: fogData.memoryLimit,
    cpuLimit: fogData.cpuLimit,
    logLimit: fogData.logLimit,
    logDirectory: fogData.logDirectory,
    logFileCount: fogData.logFileCount,
    gpsMode: fogData.gpsMode,
    gpsDevice: fogData.gpsDevice,
    gpsScanFrequency: fogData.gpsScanFrequency,
    edgeGuardFrequency: fogData.edgeGuardFrequency,
    statusFrequency: fogData.statusFrequency,
    changeFrequency: fogData.changeFrequency,
    watchdogEnabled: fogData.watchdogEnabled,
    latitude: fogData.latitude,
    longitude: fogData.longitude,
    logLevel: fogData.logLevel,
    availableDiskThreshold: fogData.availableDiskThreshold,
    pruningFrequency: fogData.pruningFrequency,
    timeZone: fogData.timeZone
  }
  return resp
}

const updateAgentConfig = async function (updateData, fog, transaction) {
  await Validator.validate(updateData, Validator.schemas.updateAgentConfig)

  let update = {
    networkInterface: updateData.networkInterface,
    containerEngineUrl: updateData.containerEngineUrl,
    diskLimit: updateData.diskLimit,
    diskDirectory: updateData.diskDirectory,
    memoryLimit: updateData.memoryLimit,
    cpuLimit: updateData.cpuLimit,
    logLimit: updateData.logLimit,
    logDirectory: updateData.logDirectory,
    logFileCount: updateData.logFileCount,
    statusFrequency: updateData.statusFrequency,
    changeFrequency: updateData.changeFrequency,
    watchdogEnabled: updateData.watchdogEnabled,
    latitude: updateData.latitude,
    longitude: updateData.longitude,
    gpsMode: updateData.gpsMode,
    gpsDevice: updateData.gpsDevice,
    gpsScanFrequency: updateData.gpsScanFrequency,
    edgeGuardFrequency: updateData.edgeGuardFrequency,
    pruningFrequency: updateData.pruningFrequency,
    availableDiskThreshold: updateData.availableDiskThreshold,
    logLevel: updateData.logLevel,
    timeZone: updateData.timeZone
  }
  update = AppHelper.deleteUndefinedFields(update)

  await FogManager.update({
    uuid: fog.uuid
  }, update, transaction)
}

const updateAgentGpsEndPoint = async function (updateData, fog, transaction) {
  await Validator.validate(updateData, Validator.schemas.updateAgentGps)

  let update = {
    latitude: updateData.latitude,
    longitude: updateData.longitude
  }
  update = AppHelper.deleteUndefinedFields(update)

  await FogManager.update({
    uuid: fog.uuid
  }, update, transaction)
}

const getAgentConfigChanges = async function (ioFog, transaction) {
  const changeTrackings = await ChangeTrackingService.getByIoFogUuid(ioFog.uuid, transaction)
  const res = { ...CHANGE_TRACKING_DEFAULT }
  res.lastUpdated = moment().toISOString()

  for (const changeTracking of changeTrackings) {
    for (const key of CHANGE_TRACKING_KEYS) {
      res[key] = !!res[key] || !!changeTracking[key]
    }
    res.lastUpdated = changeTracking.lastUpdated
  }
  return res
}

const resetAgentConfigChanges = async function (ioFog, body, transaction) {
  await ChangeTrackingService.resetIfNotUpdated(ioFog.uuid, body.lastUpdated, transaction)
  return {}
}

const updateAgentStatus = async function (agentStatus, fog, transaction) {
  await Validator.validate(agentStatus, Validator.schemas.updateAgentStatus)

  let fogStatus = {
    daemonStatus: agentStatus.daemonStatus,
    daemonOperatingDuration: agentStatus.daemonOperatingDuration,
    daemonLastStart: agentStatus.daemonLastStart,
    memoryUsage: agentStatus.memoryUsage,
    diskUsage: agentStatus.diskUsage,
    cpuUsage: agentStatus.cpuUsage,
    memoryViolation: agentStatus.memoryViolation,
    diskViolation: agentStatus.diskViolation,
    cpuViolation: agentStatus.cpuViolation,
    systemAvailableDisk: agentStatus.systemAvailableDisk,
    systemAvailableMemory: agentStatus.systemAvailableMemory,
    systemTotalCpu: agentStatus.systemTotalCpu,
    systemCpus: agentStatus.systemCpus,
    systemTotalMemory: agentStatus.systemTotalMemory,
    systemTotalDisk: agentStatus.systemTotalDisk,
    systemOs: agentStatus.systemOs,
    systemOsVersion: agentStatus.systemOsVersion,
    systemKernelVersion: agentStatus.systemKernelVersion,
    securityStatus: agentStatus.securityStatus,
    securityViolationInfo: agentStatus.securityViolationInfo,
    repositoryCount: agentStatus.repositoryCount,
    repositoryStatus: agentStatus.repositoryStatus,
    systemTime: agentStatus.systemTime,
    ipAddress: agentStatus.ipAddress,
    ipAddressExternal: agentStatus.ipAddressExternal,
    availableRuntimes: agentStatus.availableRuntimes != null
      ? JSON.stringify(agentStatus.availableRuntimes)
      : undefined,
    lastCommandTime: agentStatus.lastCommandTime,
    tunnelStatus: agentStatus.tunnelStatus,
    version: agentStatus.version,
    isReadyToUpgrade: agentStatus.isReadyToUpgrade,
    isReadyToRollback: agentStatus.isReadyToRollback,
    activeVolumeMounts: agentStatus.activeVolumeMounts,
    volumeMountLastUpdate: agentStatus.volumeMountLastUpdate,
    gpsStatus: agentStatus.gpsStatus,
    runtimeClasses: _stringifyStatusField(agentStatus.runtimeClasses),
    availableCdiDevices: _stringifyStatusField(agentStatus.availableCdiDevices),
    modelStatus: _stringifyStatusField(agentStatus.modelStatus),
    activeModels: agentStatus.activeModels,
    modelLastUpdate: agentStatus.modelLastUpdate,
    knowledgeStatus: _stringifyStatusField(agentStatus.knowledgeStatus),
    activeKnowledge: agentStatus.activeKnowledge,
    knowledgeLastUpdate: agentStatus.knowledgeLastUpdate
  }

  fogStatus = AppHelper.deleteUndefinedFields(fogStatus)

  const receiptTime = Date.now()
  const agentLastStatusTime = Number(agentStatus.lastStatusTime)
  if (Number.isFinite(agentLastStatusTime) && Math.abs(receiptTime - agentLastStatusTime) > AGENT_LAST_STATUS_SKEW_MS) {
    logger.warn(
      `Agent lastStatusTime ${agentLastStatusTime} differs from Controller receipt time ${receiptTime} for fog ${fog.uuid}`
    )
  }
  fogStatus.lastStatusTime = receiptTime

  const existingFog = await FogManager.findOne({
    uuid: fog.uuid
  }, transaction)

  const platformStatus = await FogPlatformStatusManager.getParsedStatus(fog.uuid, transaction)
  const platformGating = platformStatus && !['Ready', 'Deleting'].includes(platformStatus.phase)
  const migrationGating = existingFog.warningMessage &&
    existingFog.warningMessage.startsWith('Platform reconcile:')

  if (platformGating || migrationGating) {
    fogStatus.daemonStatus = FogStates.WARNING
  } else {
    fogStatus.daemonStatus = agentStatus.daemonStatus
  }

  if (agentStatus.warningMessage.includes('HW signature changed') || agentStatus.warningMessage.includes('HW signature mismatch')) {
    fogStatus.securityStatus = 'WARNING'
    fogStatus.securityViolationInfo = 'Quarantined: HW signature mismatch'
  } else {
    fogStatus.securityStatus = 'OK'
    fogStatus.securityViolationInfo = 'No violation'
  }

  await FogManager.update({
    uuid: fog.uuid
  }, fogStatus, transaction)

  await _updateMicroserviceStatuses(JSON.parse(agentStatus.microserviceStatus), fog, transaction)
  await MicroserviceService.deleteNotRunningMicroservices(fog, transaction)
}

const _updateMicroserviceStatuses = async function (microserviceStatus, fog, transaction) {
  const reported = Array.isArray(microserviceStatus) ? microserviceStatus : []
  for (const status of reported) {
    let observedStatus = {
      containerId: status.containerId,
      status: status.status,
      healthStatus: status.healthStatus,
      startTime: status.startTime,
      operatingDuration: status.operatingDuration,
      cpuUsage: coerceRuntimeMetric(status.cpuUsage),
      memoryUsage: coerceRuntimeMetric(status.memoryUsage),
      percentage: status.percentage,
      errorMessage: status.errorMessage,
      ipAddress: status.ipAddress,
      execSessionIds: status.execSessionIds,
      podId: status.podId
    }
    applyRuntimeMetrics(observedStatus, observedStatus.status)
    applyCrashExtras(observedStatus, status)
    applyImagePullStatus(observedStatus, status)
    observedStatus = AppHelper.deleteUndefinedFields(observedStatus)
    const microservice = await MicroserviceManager.findOne({
      uuid: status.id
    }, transaction)
    if (microservice && fog.uuid === microservice.iofogUuid) {
      await MicroserviceStatusManager.update({
        microserviceUuid: status.id
      }, observedStatus, transaction)
    }
  }
  await _reconcileOmittedMicroserviceStatuses(reported, fog, transaction)
}

const _reconcileOmittedMicroserviceStatuses = async function (reportedStatuses, fog, transaction) {
  const reportedIds = new Set(reportedStatuses.map((item) => item.id).filter(Boolean))
  const assigned = await MicroserviceManager.findAll({ iofogUuid: fog.uuid }, transaction)
  const omitted = (assigned || []).filter((ms) => !reportedIds.has(ms.uuid))
  if (!omitted.length) {
    return
  }

  const applicationIds = [...new Set(omitted.map((ms) => ms.applicationId).filter((id) => id != null))]
  const applications = applicationIds.length
    ? await ApplicationManager.findAll({ id: applicationIds }, transaction)
    : []
  const applicationById = new Map((applications || []).map((app) => [app.id, app]))

  const stoppedUuids = []
  const unknownUuids = []
  for (const ms of omitted) {
    const application = applicationById.get(ms.applicationId)
    const desiredInactive = !ms.isActivated || (application && !application.isActivated)
    if (desiredInactive) {
      stoppedUuids.push(ms.uuid)
    } else {
      unknownUuids.push(ms.uuid)
    }
  }

  const zeros = zeroRuntimeMetrics()
  if (stoppedUuids.length) {
    await MicroserviceStatusManager.update(
      { microserviceUuid: stoppedUuids },
      Object.assign({ status: microserviceState.STOPPED }, zeros),
      transaction
    )
  }
  if (unknownUuids.length) {
    await MicroserviceStatusManager.update(
      { microserviceUuid: unknownUuids },
      Object.assign({ status: microserviceState.UNKNOWN }, zeros),
      transaction
    )
  }

  const omittedUuids = stoppedUuids.concat(unknownUuids)
  await MicroserviceExecStatusManager.update(
    { microserviceUuid: omittedUuids },
    { status: microserviceExecState.INACTIVE, execSessionId: '' },
    transaction
  )
}

const _mapExtraHost = function (extraHost) {
  return `${extraHost.name}:${extraHost.value}`
}

/**
 * Resolve service account rules from roleRef
 * @param {Object} serviceAccount - Service account object (from relationship or lookup)
 * @param {Object} transaction - Database transaction
 * @returns {Object|null} Service account with resolved rules or null if not found
 */
async function _resolveServiceAccountRules (serviceAccount, transaction) {
  try {
    // If serviceAccount is already loaded from relationship, use it
    // Otherwise, it might be null/undefined
    if (!serviceAccount || !serviceAccount.roleRef) {
      return null
    }

    // Get role from roleRef (check system roles first, then database)
    const role = await RbacRoleManager.getRoleWithRules(serviceAccount.roleRef.name, transaction)
    if (!role) {
      return null
    }

    return {
      name: serviceAccount.name,
      roleRef: serviceAccount.roleRef,
      rules: role.rules
    }
  } catch (error) {
    // If service account doesn't exist or error, return null
    return null
  }
}

const getAgentMicroservices = async function (fog, transaction) {
  const microservices = await MicroserviceManager.findAllActiveApplicationMicroservices(fog.uuid, transaction)

  const archId = fog.archId

  const response = []
  for (const microservice of microservices) {
    const images = (microservice.images && microservice.images.length > 0) ? microservice.images : microservice.catalogItem.images
    const image = images.find((image) => image.archId === archId)
    const imageId = image ? image.containerImage : ''
    if (!imageId || imageId === '') {
      continue
    }

    const isRouter = await MicroserviceService.isMicroserviceRouter(microservice, transaction)
    const isNats = await MicroserviceService.isMicroserviceNats(microservice, transaction)
    const msvcApp = await ApplicationManager.findOne({ id: microservice.applicationId }, transaction)
    if (!msvcApp) {
      continue
    }
    const application = msvcApp.name
    const env = microservice.env && microservice.env.map((it) => {
      return {
        key: it.key,
        value: it.value
      }
    })
    const cmd = microservice.cmd && microservice.cmd.sort((a, b) => a.id - b.id).map((it) => it.cmd)
    const cdiDevices = microservice.cdiDevices && microservice.cdiDevices.sort((a, b) => a.id - b.id).map((it) => it.cdiDevices)
    const capAdd = microservice.capAdd && microservice.capAdd.sort((a, b) => a.id - b.id).map((it) => it.capAdd)
    const capDrop = microservice.capDrop && microservice.capDrop.sort((a, b) => a.id - b.id).map((it) => it.capDrop)
    const registryId = microservice.catalogItem && microservice.catalogItem.registry ? microservice.catalogItem.registry.id : microservice.registry.id

    const extraHosts = microservice.extraHosts ? microservice.extraHosts.map(_mapExtraHost) : []

    // Process health check data - handle both old and new formats
    let healthCheck = null

    if (microservice.healthCheck) {
      // Handle the test field - it could be already an array or a JSON string
      let testData = microservice.healthCheck.test
      if (testData && testData !== null && testData !== undefined && testData.length > 0) {
        if (typeof testData === 'string') {
          // It's a JSON string, try to parse it
          try {
            testData = JSON.parse(testData)
          } catch (e) {
            // If not valid JSON, treat as a single string command
            testData = [testData]
          }
        } else if (!Array.isArray(testData)) {
          // If it's not an array, convert to array
          testData = [testData]
        }
        // If it's already an array, leave as is
      }

      healthCheck = {
        test: testData,
        interval: microservice.healthCheck.interval,
        timeout: microservice.healthCheck.timeout,
        startPeriod: microservice.healthCheck.startPeriod,
        startInterval: microservice.healthCheck.startInterval,
        retries: microservice.healthCheck.retries
      }
    } else {
      healthCheck = {}
    }

    const responseMicroservice = {
      uuid: microservice.uuid,
      name: microservice.name,
      application,
      imageId,
      config: microservice.config,
      annotations: microservice.annotations,
      rebuild: microservice.rebuild,
      hostNetworkMode: microservice.hostNetworkMode,
      isPrivileged: microservice.isPrivileged,
      cpuSetCpus: microservice.cpuSetCpus,
      memoryLimit: microservice.memoryLimit,
      healthCheck,
      pidMode: microservice.pidMode,
      ipcMode: microservice.ipcMode,
      runAsUser: microservice.runAsUser,
      platform: microservice.platform,
      runtime: microservice.runtime,
      logSize: parseInt(microservice.logSize) || constants.MICROSERVICE_DEFAULT_LOG_SIZE,
      registryId,
      portMappings: microservice.ports,
      volumeMappings: microservice.volumeMappings,
      delete: microservice.delete,
      deleteWithCleanup: microservice.deleteWithCleanup,
      env,
      extraHosts,
      cmd,
      cdiDevices,
      capAdd,
      capDrop,
      isRouter,
      isNats,
      isController: microservice.isController,
      schedule: microservice.schedule
    }

    CatalogContainer.applyAgentContainerFields(responseMicroservice, microservice, {
      cmd,
      entrypoint: CatalogContainer.tokensFromRows(microservice.entrypoint, 'entrypoint'),
      devices: CatalogContainer.devicesFromRows(microservice.devices),
      tmpfs: CatalogContainer.tmpfsFromRows(microservice.tmpfs),
      ulimits: CatalogContainer.ulimitsFromRows(microservice.ulimits),
      models: CatalogContainer.catalogFromRows(microservice.microserviceModel, microservice.modelItems),
      knowledge: CatalogContainer.catalogFromRows(microservice.microserviceKnowledge, microservice.knowledgeItems)
    })

    // Resolve service account with rules from relationship
    const serviceAccountData = await _resolveServiceAccountRules(microservice.serviceAccount, transaction)
    if (serviceAccountData) {
      responseMicroservice.serviceAccount = {
        name: serviceAccountData.name,
        roleRef: serviceAccountData.roleRef,
        rules: serviceAccountData.rules
      }
    } else {
      // If service account doesn't exist, create default one or leave null
      // For now, we'll leave it null - the agent should handle this gracefully
      responseMicroservice.serviceAccount = null
    }

    response.push(responseMicroservice)
    // Only a request that this answer holds: a newer one must reach the agent with its next read
    if (microservice.rebuild) {
      await MicroserviceManager.update({
        uuid: microservice.uuid
      }, {
        rebuild: false
      }, transaction)
    }
  }

  return {
    microservices: response
  }
}

const getAgentMicroservice = async function (microserviceUuid, fog, transaction) {
  const microservice = await MicroserviceManager.findOneWithDependencies({
    uuid: microserviceUuid,
    iofogUuid: fog.uuid
  }, {}, transaction)

  if (!microservice) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_MICROSERVICE_UUID, microserviceUuid))
  }
  return {
    microservice
  }
}

const getAgentRegistries = async function (fog, transaction) {
  const registries = await RegistryManager.findAll({}, transaction)
  return {
    registries: registries.map(toAgentRegistry)
  }
}

const getAgentTunnel = async function (fog, transaction) {
  const tunnel = await TunnelManager.findOne({
    iofogUuid: fog.uuid
  }, transaction)

  if (!tunnel) {
    throw new Errors.NotFoundError(ErrorMessages.TUNNEL_NOT_FOUND)
  }

  return {
    tunnel
  }
}

const getAgentChangeVersionCommand = async function (fog, transaction) {
  const versionCommand = await FogVersionCommandManager.findOne({
    iofogUuid: fog.uuid
  }, transaction)
  if (!versionCommand) {
    throw new Errors.NotFoundError(ErrorMessages.VERSION_COMMAND_NOT_FOUND)
  }

  const provision = await refreshProvisionKeyForFog(fog.uuid, transaction)

  const response = {
    versionCommand: versionCommand.versionCommand,
    provisionKey: provision.provisionKey,
    expirationTime: provision.expirationTime
  }

  if (versionCommand.semver) {
    response.semver = versionCommand.semver
  }

  return response
}

const deleteNode = async function (fog, transaction) {
  const nats = await NatsInstanceManager.findByFog(fog.uuid, transaction)
  if (nats && !nats.isLeaf) {
    await ReconcileOutboxManager.enqueueNatsPeerRemoval({ serverName: fog.name, fogUuid: fog.uuid }, transaction)
  }
  await FogManager.delete({
    uuid: fog.uuid
  }, transaction)
}

async function _checkMicroservicesFogType (fog, archId, transaction) {
  const where = {
    iofogUuid: fog.uuid
  }
  const microservices = await MicroserviceManager.findAllWithDependencies(where, {}, transaction)
  if (microservices) {
    const invalidMicroservices = []

    for (const microservice of microservices) {
      let exists = false
      const images = (microservice.images && microservice.images.length > 0) ? microservice.images : microservice.catalogItem.images
      for (const image of images) {
        if (image.archId === archId) {
          exists = true
          break
        }
      }

      if (!exists) {
        invalidMicroservices.push(microservice)
      }
    }

    if (invalidMicroservices.length > 0) {
      let errorMsg = ErrorMessages.INVALID_MICROSERVICES_FOG_TYPE
      for (const error of invalidMicroservices) {
        errorMsg = errorMsg + ' "' + error.name + '" microservice\n'
      }
      throw new Errors.ValidationError(errorMsg)
    }
  }
}

const getControllerCA = async function (fog, transaction) {
  const devMode = config.getBoolean('server.devMode', false)
  if (devMode) {
    throw new Errors.ValidationError('Controller is in development mode')
  }

  const { getListenerTlsMaterial, getListenerTrustCaBase64 } = require('../utils/tls-config')
  const material = getListenerTlsMaterial()
  if (!material.enabled) {
    throw new Errors.ValidationError('No valid SSL certificate configuration found')
  }

  return getListenerTrustCaBase64(material)
}

// New endpoint: Get active log sessions for agent
const getAgentLogSessions = async function (fog, transaction) {
  const Op = require('sequelize').Op

  const microservices = await MicroserviceManager.findAll(
    { iofogUuid: fog.uuid },
    transaction
  )

  const allSessions = []
  const microserviceUuids = microservices.map(ms => ms.uuid)

  if (microserviceUuids.length > 0) {
    const msSessions = await MicroserviceLogStatusManager.findAll(
      {
        microserviceUuid: { [Op.in]: microserviceUuids },
        status: { [Op.in]: ['PENDING', 'ACTIVE'] },
        userConnected: true
      },
      transaction
    )

    for (const session of msSessions) {
      allSessions.push({
        microserviceUuid: session.microserviceUuid,
        sessionId: session.sessionId,
        tailConfig: JSON.parse(session.tailConfig),
        status: session.status,
        agentConnected: session.agentConnected
      })
    }
  }

  const fogSessions = await FogLogStatusManager.findAll(
    {
      iofogUuid: fog.uuid,
      status: { [Op.in]: ['PENDING', 'ACTIVE'] },
      userConnected: true
    },
    transaction
  )

  for (const session of fogSessions) {
    allSessions.push({
      iofogUuid: fog.uuid,
      sessionId: session.sessionId,
      tailConfig: JSON.parse(session.tailConfig),
      status: session.status,
      agentConnected: session.agentConnected
    })
  }

  return { logSessions: allSessions }
}

const getAgentExecSessions = async function (fog, transaction) {
  const Op = require('sequelize').Op

  const microservices = await MicroserviceManager.findAll(
    { iofogUuid: fog.uuid },
    transaction
  )

  const allSessions = []
  const microserviceUuids = microservices.map(ms => ms.uuid)

  if (microserviceUuids.length > 0) {
    const msSessions = await MicroserviceExecSessionManager.findAll(
      {
        microserviceUuid: { [Op.in]: microserviceUuids },
        status: { [Op.in]: ['PENDING', 'ACTIVE'] },
        userConnected: true
      },
      transaction
    )

    for (const session of msSessions) {
      allSessions.push({
        microserviceUuid: session.microserviceUuid,
        sessionId: session.sessionId,
        status: session.status,
        agentConnected: session.agentConnected
      })
    }
  }

  return { execSessions: allSessions }
}

const getAgentLinkedVolumeMounts = async function (fog, transaction) {
  const volumeMounts = []
  const resourceAttributes = [
    'uuid',
    'name',
    'version',
    'configMapName',
    'secretName'
  ]
  const resources = await fog.getVolumeMounts({ attributes: resourceAttributes, transaction })
  for (const resource of resources) {
    const resourceObject = resource.toJSON()
    let data = null
    let type = null

    if (resourceObject.configMapName) {
      // Handle ConfigMap
      type = 'configMap'
      const configMap = await ConfigMapManager.getConfigMap(resourceObject.configMapName, transaction)
      if (configMap) {
        // For configmaps, we need to base64 encode all values
        data = Object.entries(configMap.data).reduce((acc, [key, value]) => {
          acc[key] = Buffer.from(String(value)).toString('base64')
          return acc
        }, {})
      }
    } else if (resourceObject.secretName) {
      // Handle Secret
      type = 'secret'
      const secret = await SecretManager.getSecret(resourceObject.secretName, transaction)
      if (secret) {
        if (secret.type === 'tls') {
          // For TLS secrets, values are already base64 encoded
          data = secret.data
        } else {
          // For Opaque secrets, we need to base64 encode all values
          data = Object.entries(secret.data).reduce((acc, [key, value]) => {
            acc[key] = Buffer.from(String(value)).toString('base64')
            return acc
          }, {})
        }
      }
    }

    // The agent keeps what it gets until the version changes, so an empty volume would stay empty.
    // The secret or config map is missing when it is deleted during this request.
    if (!data) {
      logger.warn(`Volume mount ${resourceObject.name} is not sent to agent ${fog.uuid}: its ${type || 'source'} does not exist`)
      continue
    }

    // Create final response object without configMapName and secretName
    const responseObject = {
      uuid: resourceObject.uuid,
      name: resourceObject.name,
      version: resourceObject.version,
      type,
      data
    }
    volumeMounts.push(responseObject)
  }
  return volumeMounts
}

function _toPlain (row) {
  if (!row) {
    return null
  }
  return typeof row.toJSON === 'function' ? row.toJSON() : row
}

const getAgentLinkedModels = async function (fog, transaction) {
  if (!fog || typeof fog.getModels !== 'function') {
    return []
  }

  const resources = await fog.getModels({
    attributes: ['uuid', 'name', 'repo', 'revision', 'files', 'format', 'registryId'],
    joinTableAttributes: [],
    transaction
  })

  const models = []
  for (const resource of resources) {
    const row = _toPlain(resource)
    if (!row || !row.uuid || !row.name) {
      continue
    }
    models.push({
      uuid: row.uuid,
      name: row.name,
      repo: row.repo,
      revision: row.revision != null ? row.revision : '',
      registryId: row.registryId,
      files: Array.isArray(row.files) ? row.files : [],
      format: row.format
    })
  }
  return models
}

function _knowledgeFiles (value) {
  if (Array.isArray(value)) {
    return value
  }
  if (value == null || value === '') {
    return []
  }
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value)
      return Array.isArray(parsed) ? parsed : []
    } catch (e) {
      return []
    }
  }
  return []
}

const getAgentLinkedKnowledge = async function (fog, transaction) {
  if (!fog || typeof fog.getKnowledge !== 'function') {
    return []
  }

  const resources = await fog.getKnowledge({
    attributes: ['uuid', 'name', 'repo', 'revision', 'files', 'format', 'registryId'],
    joinTableAttributes: [],
    transaction
  })

  const knowledge = []
  for (const resource of resources) {
    const row = _toPlain(resource)
    if (!row || !row.uuid || !row.name) {
      continue
    }
    const item = {
      uuid: row.uuid,
      name: row.name,
      repo: row.repo,
      revision: row.revision != null ? row.revision : '',
      registryId: row.registryId,
      files: _knowledgeFiles(row.files)
    }
    if (row.format != null && row.format !== '') {
      item.format = row.format
    }
    knowledge.push(item)
  }
  return knowledge
}

const getAgentLinkedRuntimeClasses = async function (fog, transaction) {
  if (!fog || typeof fog.getRuntimeClassLinks !== 'function') {
    return []
  }

  const resources = await fog.getRuntimeClassLinks({
    attributes: ['name', 'handler'],
    joinTableAttributes: [],
    transaction
  })

  const runtimeClasses = []
  for (const resource of resources) {
    const row = _toPlain(resource)
    if (!row || !row.name || !row.handler) {
      continue
    }
    runtimeClasses.push({
      name: row.name,
      handler: row.handler
    })
  }
  return runtimeClasses
}

module.exports = {
  agentProvision: TransactionDecorator.generateTransaction(agentProvision),
  agentDeprovision: TransactionDecorator.generateTransaction(agentDeprovision),
  getAgentConfig: TransactionDecorator.generateTransaction(getAgentConfig),
  updateAgentConfig: TransactionDecorator.generateTransaction(updateAgentConfig),
  updateAgentGpsEndPoint: TransactionDecorator.generateTransaction(updateAgentGpsEndPoint),
  getAgentConfigChanges: TransactionDecorator.generateTransaction(getAgentConfigChanges),
  resetAgentConfigChanges: TransactionDecorator.generateTransaction(resetAgentConfigChanges),
  updateAgentStatus: TransactionDecorator.generateTransaction(updateAgentStatus),
  getAgentMicroservices: TransactionDecorator.generateTransaction(getAgentMicroservices),
  getAgentMicroservice: TransactionDecorator.generateTransaction(getAgentMicroservice),
  getAgentRegistries: TransactionDecorator.generateTransaction(getAgentRegistries),
  getAgentTunnel: TransactionDecorator.generateTransaction(getAgentTunnel),
  getAgentChangeVersionCommand: TransactionDecorator.generateTransaction(getAgentChangeVersionCommand),
  deleteNode: TransactionDecorator.generateTransaction(deleteNode),
  getAgentLinkedVolumeMounts: TransactionDecorator.generateTransaction(getAgentLinkedVolumeMounts),
  getAgentLinkedModels: TransactionDecorator.generateTransaction(getAgentLinkedModels),
  getAgentLinkedKnowledge: TransactionDecorator.generateTransaction(getAgentLinkedKnowledge),
  getAgentLinkedRuntimeClasses: TransactionDecorator.generateTransaction(getAgentLinkedRuntimeClasses),
  getControllerCA,
  getAgentLogSessions: TransactionDecorator.generateTransaction(getAgentLogSessions),
  getAgentExecSessions: TransactionDecorator.generateTransaction(getAgentExecSessions)
}
