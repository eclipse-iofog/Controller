const TransactionDecorator = require('../decorators/transaction-decorator')
const MicroserviceManager = require('../data/managers/microservice-manager')
const MicroserviceStatusManager = require('../data/managers/microservice-status-manager')
const MicroserviceExecStatusManager = require('../data/managers/microservice-exec-status-manager')
const MicroserviceArgManager = require('../data/managers/microservice-arg-manager')
const MicroserviceEntrypointManager = require('../data/managers/microservice-entrypoint-manager')
const MicroserviceDeviceManager = require('../data/managers/microservice-device-manager')
const MicroserviceTmpfsManager = require('../data/managers/microservice-tmpfs-manager')
const MicroserviceUlimitManager = require('../data/managers/microservice-ulimit-manager')
const MicroserviceModelManager = require('../data/managers/microservice-model-manager')
const MicroserviceModelItemManager = require('../data/managers/microservice-model-item-manager')
const MicroserviceKnowledgeManager = require('../data/managers/microservice-knowledge-manager')
const MicroserviceKnowledgeItemManager = require('../data/managers/microservice-knowledge-item-manager')
const MicroserviceCdiDevManager = require('../data/managers/microservice-cdi-device-manager')
const MicroserviceCapAddManager = require('../data/managers/microservice-cap-add-manager')
const MicroserviceCapDropManager = require('../data/managers/microservice-cap-drop-manager')
const MicroserviceEnvManager = require('../data/managers/microservice-env-manager')
const MicroservicePortService = require('../services/microservice-ports/microservice-port')
const MicroserviceHealthCheckManager = require('../data/managers/microservice-healthcheck-manager')
const CatalogItemImageManager = require('../data/managers/catalog-item-image-manager')
const RegistryManager = require('../data/managers/registry-manager')
// const RouterManager = require('../data/managers/router-manager')
const MicroserviceStates = require('../enums/microservice-state')
const { microserviceState, microserviceExecState } = MicroserviceStates
const VolumeMappingManager = require('../data/managers/volume-mapping-manager')
const ChangeTrackingService = require('./change-tracking-service')
const AppHelper = require('../helpers/app-helper')
const {
  validateUniqueArchIds,
  validateImageMatchesFogArch,
  validateImagesAgainstCatalog,
  imagesAreEqual
} = require('../helpers/arch-images')
const Errors = require('../helpers/errors')
const ErrorMessages = require('../helpers/error-messages')
const { slugifyName } = require('../helpers/system-naming')
const Validator = require('../schemas/index')
const ApplicationManager = require('../data/managers/application-manager')
const CatalogService = require('../services/catalog-service')
const ServiceManager = require('../data/managers/service-manager')
const ServiceServices = require('./services-service')
const ConfigMapManager = require('../data/managers/config-map-manager')
const SecretManager = require('../data/managers/secret-manager')
const VolumeMountService = require('./volume-mount-service')
const RuntimeClassService = require('./runtime-class-service')
const ModelService = require('./model-service')
const KnowledgeService = require('./knowledge-service')
const RegistryService = require('./registry-service')
const FleetModelManager = require('../data/managers/fleet-model-manager')
const FleetKnowledgeManager = require('../data/managers/fleet-knowledge-manager')
const CatalogContainer = require('../helpers/microservice-container-catalog')
const MicroserviceChanges = require('../helpers/microservice-changes')
const WorkloadSpec = require('./microservice-workload-spec')
const RbacServiceAccountManager = require('../data/managers/rbac-service-account-manager')
const RbacRoleManager = require('../data/managers/rbac-role-manager')
const NatsAuthService = require('./nats-auth-service')
const NatsCaService = require('./nats-ca-service')
const NatsUserRuleManager = require('../data/managers/nats-user-rule-manager')
const NatsRuleJwtValidation = require('../helpers/nats-rule-jwt-validation')
const NatsInstanceManager = require('../data/managers/nats-instance-manager')
const { resolveNatsServerUrl } = require('../helpers/nats-server-url')
const {
  applyRuntimeMetrics,
  projectStatusForApi,
  zeroRuntimeMetrics
} = require('../helpers/microservice-runtime-metrics')

const Op = require('sequelize').Op
const FogManager = require('../data/managers/iofog-manager')
const MicroserviceExtraHostManager = require('../data/managers/microservice-extra-host-manager')
const { VOLUME_MAPPING_DEFAULT } = require('../helpers/constants')
const { applyVolumeMappingScope, PRIVATE_SCOPE } = require('../helpers/volume-mapping-scope')
const constants = require('../helpers/constants')
const logger = require('../logger')

const SERVICE_ACCOUNT_VOLUME_TYPE = 'serviceAccount'
const SERVICE_ACCOUNT_VOLUME_CONTAINER_DESTINATION = '/var/run/secrets/edgelet.iofog.org/serviceaccount'
const SERVICE_ACCOUNT_VOLUME_ACCESS_MODE = 'ro'

async function _resolveServiceAccountForUserResponse (microservice, transaction) {
  let serviceAccount = microservice.serviceAccount
  if (!serviceAccount && microservice.uuid) {
    serviceAccount = await RbacServiceAccountManager.findOneByMicroserviceUuid(microservice.uuid, transaction)
  }
  if (!serviceAccount) {
    return null
  }
  const plain = serviceAccount.get ? serviceAccount.get({ plain: true }) : serviceAccount
  if (!plain.roleRef) {
    return null
  }
  return {
    roleRef: plain.roleRef
  }
}
const NATS_CREDS_PATH_ENV = 'NATS_CREDS_PATH'
const NATS_CREDS_MOUNT_DIR = '/etc/nats/creds'
const NATS_SERVER_URL_ENV = 'NATS_SERVER_URL'
const NATS_CA_PATH_ENV = 'NATS_CA_PATH'

async function _upsertMicroserviceEnv (microserviceUuid, key, value, transaction) {
  const existing = await MicroserviceEnvManager.findOne({ microserviceUuid, key }, transaction)
  if (existing) {
    if (existing.value === value) {
      return false
    }
    await MicroserviceEnvManager.update({ id: existing.id }, { value }, transaction)
  } else {
    await MicroserviceEnvManager.create({ microserviceUuid, key, value }, transaction)
  }
  return true
}

async function _resolveNatsServerUrlForMicroservice (microservice, transaction) {
  const localNats = await NatsInstanceManager.findByFog(microservice.iofogUuid, transaction)
  if (localNats) {
    return resolveNatsServerUrl({
      hostNetworkMode: microservice.hostNetworkMode,
      localNats
    })
  }

  const hub = await NatsInstanceManager.findOne({ isHub: true }, transaction)
  return resolveNatsServerUrl({
    hostNetworkMode: microservice.hostNetworkMode,
    hub
  })
}

/**
 * Create or update service account for a microservice
 * @param {string} microserviceUuid - UUID of the microservice
 * @param {string} microserviceName - Name of the microservice (used as service account name)
 * @param {string|null|undefined} roleRefName - Name of the role to reference (defaults to 'microservice' if not provided)
 * @param {Object} transaction - Database transaction
 * @returns {Object} Service account object
 */
async function _createOrUpdateServiceAccountForMicroservice (microserviceUuid, microserviceName, roleRefName, transaction) {
  const roleName = (roleRefName && typeof roleRefName === 'string' && roleRefName.trim() !== '') ? roleRefName : 'microservice'

  const role = await RbacRoleManager.getRoleWithRules(roleName, transaction)
  if (!role) {
    throw new Errors.ValidationError(`Referenced role '${roleName}' does not exist`)
  }

  const microservice = await MicroserviceManager.findOne({ uuid: microserviceUuid }, transaction)
  if (!microservice || microservice.applicationId == null) {
    throw new Errors.ValidationError('Microservice or application not found for service account creation')
  }

  return RbacServiceAccountManager.createServiceAccount({
    microserviceUuid,
    applicationId: microservice.applicationId,
    name: microserviceName,
    roleRef: {
      kind: 'Role',
      name: roleName
    }
  }, transaction)
}

/**
 * Applies the serviceAccount field of a microservice update.
 * An update without the field keeps the current role. An empty field sets the default role.
 */
async function _updateServiceAccountForMicroservice (microserviceUuid, microserviceName, serviceAccount, transaction) {
  if (serviceAccount === undefined) {
    const current = await RbacServiceAccountManager.findOneByMicroserviceUuid(microserviceUuid, transaction)
    if (current) {
      return current
    }
  }
  const roleRefName = serviceAccount?.roleRef?.name
  return _createOrUpdateServiceAccountForMicroservice(microserviceUuid, microserviceName, roleRefName, transaction)
}

/** An update without a log size keeps the current one. */
function _logSizeForUpdate (logSize) {
  if (logSize === undefined) {
    return undefined
  }
  return (logSize || constants.MICROSERVICE_DEFAULT_LOG_SIZE) * 1
}

/**
 * Gives a microservice the NATS server URL and the CA that signs the server certificates.
 * A container only reads these when it starts, so a microservice that already had NATS
 * access is rebuilt when one of them changes.
 */
async function _applyNatsConnectionSettings (microservice, transaction) {
  const caAdded = await NatsCaService.ensureCaMount(microservice, transaction)
  const caPathChanged = await _upsertMicroserviceEnv(microservice.uuid, NATS_CA_PATH_ENV, NatsCaService.CA_FILE_PATH, transaction)
  let changed = caAdded || caPathChanged
  try {
    const natsServerUrl = await _resolveNatsServerUrlForMicroservice(microservice, transaction)
    const urlChanged = await _upsertMicroserviceEnv(microservice.uuid, NATS_SERVER_URL_ENV, natsServerUrl, transaction)
    changed = changed || urlChanged
  } finally {
    // Also when there is no server to connect to: the CA is saved by then.
    if (changed && microservice.natsCredsSecretName) {
      await MicroserviceManager.update({ uuid: microservice.uuid }, { rebuild: true }, transaction)
      await ChangeTrackingService.update(microservice.iofogUuid, ChangeTrackingService.events.microserviceList, transaction)
    }
  }
}

/** Updates the NATS URL and CA of every microservice with NATS access on an agent. */
async function refreshNatsConnectionSettingsForFog (iofogUuid, transaction) {
  const microservices = await MicroserviceManager.findAll({ iofogUuid, natsAccess: true }, transaction)
  for (const microservice of microservices || []) {
    try {
      await _applyNatsConnectionSettings(microservice, transaction)
    } catch (error) {
      if (error.name !== 'ValidationError') {
        throw error
      }
      logger.warn(`NATS server URL of microservice ${microservice.uuid} not updated: ${error.message}`)
    }
  }
}

async function hasMissingNatsCaForFog (iofogUuid, transaction) {
  const microservices = await MicroserviceManager.findAll({ iofogUuid, natsAccess: true }, transaction)
  for (const microservice of microservices || []) {
    if (!(await MicroserviceEnvManager.findOne({ microserviceUuid: microservice.uuid, key: NATS_CA_PATH_ENV }, transaction))) {
      return true
    }
  }
  return false
}

async function _ensureNatsCredsForMicroservice (microservice, transaction) {
  if (!microservice.iofogUuid) {
    return
  }

  const { account, user } = await NatsAuthService.ensureUserForMicroservice(microservice, transaction)
  const credsSecretName = user.credsSecretName

  try {
    await VolumeMountService.getVolumeMountEndpoint(credsSecretName, transaction)
  } catch (err) {
    if (err.name !== 'NotFoundError') {
      throw err
    }
    await VolumeMountService.createVolumeMountEndpoint({ name: credsSecretName, secretName: credsSecretName }, transaction)
  }

  const linkedFogUuids = await VolumeMountService.findVolumeMountedFogNodes(credsSecretName, transaction)
  if (!linkedFogUuids.includes(microservice.iofogUuid)) {
    await VolumeMountService.linkVolumeMountEndpoint(credsSecretName, [microservice.iofogUuid], transaction)
  }
  const application = microservice.application || await ApplicationManager.findOne({ id: microservice.applicationId }, transaction)
  const accountName = application ? application.name : account.name
  const credsPath = `${slugifyName(accountName, 64)}/${slugifyName(microservice.name, 64)}.creds`
  const containerDest = NATS_CREDS_MOUNT_DIR
  const existingMapping = await VolumeMappingManager.findOne({
    microserviceUuid: microservice.uuid,
    hostDestination: credsSecretName,
    containerDestination: containerDest,
    type: 'volumeMount'
  }, transaction)
  if (!existingMapping) {
    await VolumeMappingManager.create({
      microserviceUuid: microservice.uuid,
      hostDestination: credsSecretName,
      containerDestination: containerDest,
      accessMode: 'ro',
      type: 'volumeMount'
    }, transaction)
  }

  await _upsertMicroserviceEnv(
    microservice.uuid,
    NATS_CREDS_PATH_ENV,
    `${containerDest}/${credsPath}`,
    transaction
  )
  await _applyNatsConnectionSettings(microservice, transaction)

  await MicroserviceManager.update(
    { uuid: microservice.uuid },
    {
      natsAccess: true,
      natsAccountId: account.id,
      natsUserId: user.id,
      natsCredsSecretName: credsSecretName
    },
    transaction
  )
}

async function _detachNatsCredsForMicroservice (microservice, transaction) {
  if (!microservice.natsCredsSecretName) {
    return
  }

  await MicroserviceEnvManager.delete(
    { microserviceUuid: microservice.uuid, key: NATS_CREDS_PATH_ENV },
    transaction
  )
  await MicroserviceEnvManager.delete(
    { microserviceUuid: microservice.uuid, key: NATS_SERVER_URL_ENV },
    transaction
  )
  await MicroserviceEnvManager.delete(
    { microserviceUuid: microservice.uuid, key: NATS_CA_PATH_ENV },
    transaction
  )
  await NatsCaService.removeCaMount(microservice, transaction)

  await VolumeMappingManager.delete({
    microserviceUuid: microservice.uuid,
    hostDestination: microservice.natsCredsSecretName,
    type: 'volumeMount'
  }, transaction)

  try {
    await VolumeMountService.unlinkVolumeMountEndpoint(microservice.natsCredsSecretName, [microservice.iofogUuid], transaction)
  } catch (err) {
    // Ignore missing volume mount or link errors
  }

  await MicroserviceManager.update(
    { uuid: microservice.uuid },
    {
      natsAccess: false,
      natsAccountId: null,
      natsUserId: null,
      natsCredsSecretName: null
    },
    transaction
  )
}

/**
 * Delete service account for a microservice
 * @param {string} microserviceUuid - UUID of the microservice
 * @param {Object} transaction - Database transaction
 */
async function _deleteServiceAccountForMicroservice (microserviceUuid, transaction) {
  try {
    await RbacServiceAccountManager.deleteByMicroserviceUuid(microserviceUuid, transaction)
  } catch (error) {
    if (error.name !== 'NotFoundError') {
      throw error
    }
    logger.warn(`Service account for microservice ${microserviceUuid} not found during deletion, continuing...`)
  }
}

async function listMicroservicesEndPoint (opt, isCLI, transaction) {
  // API retro compatibility
  const { applicationName, flowId } = opt
  let application = await _validateApplication(applicationName, isCLI, transaction)

  if (flowId) {
    // _validateApplication wil try by ID if it fails finding by name
    application = await _validateApplication(flowId, isCLI, transaction)
  }

  const where = application ? { applicationId: application.id, delete: false } : { delete: false, applicationId: { [Op.ne]: null } }

  const microservices = await MicroserviceManager.findAllExcludeFields(where, transaction)

  const res = await Promise.all(microservices.map(async (microservice) => {
    return _buildGetMicroserviceResponse(microservice.dataValues, transaction)
  }))

  return {
    microservices: res
  }
}

async function listSystemMicroservicesEndPoint (opt, isCLI, transaction) {
  const { applicationName, flowId } = opt
  let application = await _validateSystemApplication(applicationName, isCLI, transaction)

  if (flowId) {
    // _validateApplication wil try by ID if it fails finding by name
    application = await _validateSystemApplication(flowId, isCLI, transaction)
  }
  const where = application ? { applicationId: application.id, delete: false } : { delete: false, applicationId: { [Op.ne]: null } }

  const microservices = await MicroserviceManager.findAllSystemExcludeFields(where, transaction)
  const res = await Promise.all(microservices.map(async (microservice) => {
    return _buildGetMicroserviceResponse(microservice.dataValues, transaction)
  }))

  return {
    microservices: res
  }
}

async function getMicroserviceEndPoint (microserviceUuid, isCLI, transaction) {
  if (!isCLI) {
    await _validateMicroserviceOnGet(microserviceUuid, transaction)
  }

  const microservice = await MicroserviceManager.findOneExcludeFields({
    uuid: microserviceUuid, delete: false
  }, transaction)

  if (!microservice) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_MICROSERVICE_UUID, microserviceUuid))
  }

  return _buildGetMicroserviceResponse(microservice.dataValues, transaction)
}

async function getSystemMicroserviceEndPoint (microserviceUuid, isCLI, transaction) {
  if (!isCLI) {
    await _validateSystemMicroserviceOnGet(microserviceUuid, transaction)
  }

  const microservice = await MicroserviceManager.findOneExcludeFields({
    uuid: microserviceUuid, delete: false
  }, transaction)

  if (!microservice) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_MICROSERVICE_UUID, microserviceUuid))
  }

  const app = await ApplicationManager.findOne({ id: microservice.applicationId }, transaction)
  if (!app.isSystem) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_MICROSERVICE_UUID, microserviceUuid))
  }

  return _buildGetMicroserviceResponse(microservice.dataValues, transaction)
}

async function _validateLocalAppHostTemplate (extraHost, templateArgs, msvc, fogUuid, transaction) {
  if (templateArgs.length !== 4) {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.INVALID_HOST_TEMPLATE, templateArgs.join('.')))
  }
  const fog = await FogManager.findOne({ uuid: msvc.iofogUuid }, transaction)
  if (!fog) {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.NOT_FOUND_HOST_TEMPLATE, templateArgs[2]))
  }
  if (fogUuid !== fog.uuid) {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.NOT_FOUND_APPS_TEMPLATE, msvc.name))
  }

  extraHost.targetFogUuid = fog.uuid
  extraHost.value = `iofog_${msvc.uuid}`

  return extraHost
}

async function _validateAppHostTemplate (extraHost, templateArgs, fogUuid, transaction) {
  if (templateArgs.length < 4) {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.INVALID_HOST_TEMPLATE, templateArgs.join('.')))
  }
  const application = await ApplicationManager.findOne({ name: templateArgs[1] }, transaction)
  if (!application) {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.NOT_FOUND_HOST_TEMPLATE, templateArgs[1]))
  }
  const msvc = await MicroserviceManager.findOne({ applicationId: application.id, name: templateArgs[2] }, transaction)
  if (!msvc) {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.NOT_FOUND_HOST_TEMPLATE, templateArgs[2]))
  }
  extraHost.templateType = 'Apps'
  extraHost.targetMicroserviceUuid = msvc.uuid
  if (templateArgs[3] === 'local') {
    return _validateLocalAppHostTemplate(extraHost, templateArgs, msvc, fogUuid, transaction)
  }
  throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.INVALID_HOST_TEMPLATE, templateArgs.join('.')))
}

async function _validateAgentHostTemplate (extraHost, templateArgs, transaction) {
  if (templateArgs.length !== 2) {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.INVALID_HOST_TEMPLATE, templateArgs.join('.')))
  }

  extraHost.templateType = 'Agents'
  const fog = await FogManager.findOne({ name: templateArgs[1] }, transaction)
  if (!fog) {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.NOT_FOUND_HOST_TEMPLATE, templateArgs[1]))
  }
  extraHost.targetFogUuid = fog.uuid
  extraHost.value = fog.host

  return extraHost
}

async function _validateExtraHost (extraHostData, fogUuid, transaction) {
  if (extraHostData.name === 'service.local') {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.INVALID_HOST_TEMPLATE, 'Extra Host name cannot be service.local'))
  }
  const extraHost = {
    templateType: 'Litteral',
    name: extraHostData.name,
    template: extraHostData.address,
    value: extraHostData.address
  }
  if (!(extraHost.template.startsWith('${') && extraHost.template.endsWith('}'))) {
    return extraHost
  }
  const template = extraHost.value.slice(2, extraHost.value.length - 1)
  const templateArgs = template.split('.')
  extraHost.templateType = templateArgs[0]
  if (templateArgs[0] === 'Apps') {
    return _validateAppHostTemplate(extraHost, templateArgs, fogUuid, transaction)
  } else if (templateArgs[0] === 'Agents') {
    return _validateAgentHostTemplate(extraHost, templateArgs, transaction)
  }
  throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.INVALID_HOST_TEMPLATE, template))
}

async function _validateExtraHosts (microserviceData, fogUuid, transaction) {
  if (!microserviceData.extraHosts || microserviceData.extraHosts.length === 0) {
    return []
  }
  const extraHosts = []
  for (const extraHost of microserviceData.extraHosts) {
    extraHosts.push(await _validateExtraHost(extraHost, fogUuid, transaction))
  }
  return extraHosts
}

function _validateImageArch (microserviceData, fog, images) {
  validateImageMatchesFogArch(microserviceData.name, fog, images)
}

async function _findFog (microserviceData, isCLI, transaction) {
  if (!microserviceData.iofogUuid && !microserviceData.agentName) {
    return null
  }
  const fogConditions = {}
  if (microserviceData.iofogUuid) {
    fogConditions.uuid = microserviceData.iofogUuid
  } else {
    fogConditions.name = microserviceData.agentName
  }
  return FogManager.findOne(fogConditions, transaction)
}

/** Returns the agent an update names, or an empty object when it names none. */
async function _findFogForUpdate (microserviceData, isCLI, transaction) {
  const fog = await _findFog(microserviceData, isCLI, transaction)
  const agent = microserviceData.iofogUuid || microserviceData.agentName
  if (!fog && agent) {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.INVALID_IOFOG_UUID, agent))
  }
  return fog || {}
}

function _parseFogAvailableRuntimes (fog) {
  if (!fog || fog.availableRuntimes == null || fog.availableRuntimes === '') {
    return []
  }
  if (Array.isArray(fog.availableRuntimes)) {
    return fog.availableRuntimes
  }
  try {
    const parsed = JSON.parse(fog.availableRuntimes)
    return Array.isArray(parsed) ? parsed : []
  } catch (error) {
    return []
  }
}

async function _validateMicroserviceRuntime (runtime, fog, transaction) {
  if (runtime == null || runtime === '') {
    return
  }
  const availableRuntimes = _parseFogAvailableRuntimes(fog)
  if (!availableRuntimes.includes(runtime)) {
    const agentLabel = fog.name || fog.uuid || 'agent'
    throw new Errors.ValidationError(
      `Runtime '${runtime}' is not available on agent '${agentLabel}'`
    )
  }
  await RuntimeClassService.ensureRuntimeClassLinkedToFog(fog.uuid, runtime, transaction)
}

async function _assertOciRegistryForImage (registryId, transaction) {
  if (registryId == null) {
    return
  }
  await RegistryService.assertOciRegistryForImage(registryId, transaction)
}

async function _assertCatalogModelsExist (catalog, transaction) {
  const names = CatalogContainer.catalogItemNames(catalog)
  for (const name of names) {
    const model = await FleetModelManager.findOne({ name }, transaction)
    if (!model) {
      throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.MICROSERVICE_CATALOG_MODEL_NOT_FOUND, name))
    }
  }
}

async function _autoAttachCatalogModels (fogUuid, catalog, transaction) {
  if (!fogUuid) {
    return
  }
  const names = CatalogContainer.catalogItemNames(catalog)
  if (names.length === 0) {
    return
  }
  await ModelService.ensureModelsLinkedToFog(fogUuid, names, transaction)
}

async function _assertCatalogKnowledgeExist (catalog, transaction) {
  const names = CatalogContainer.catalogItemNames(catalog)
  for (const name of names) {
    const knowledge = await FleetKnowledgeManager.findOne({ name }, transaction)
    if (!knowledge) {
      throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.MICROSERVICE_KNOWLEDGE_NOT_FOUND, name))
    }
  }
}

async function _autoAttachCatalogKnowledge (fogUuid, catalog, transaction) {
  if (!fogUuid) {
    return
  }
  const names = CatalogContainer.catalogItemNames(catalog)
  if (names.length === 0) {
    return
  }
  await KnowledgeService.ensureKnowledgeLinkedToFog(fogUuid, names, transaction)
}

function _assertKnowledgeCatalogAllowed (microserviceData, microservice) {
  if (!microserviceData || microserviceData.knowledge === undefined) {
    return
  }
  const catalogItem = microservice && microservice.catalogItem
  const isSystem = catalogItem && catalogItem.category === 'SYSTEM'
  const isController = microservice && microservice.isController
  if (isSystem || isController) {
    throw new Errors.ValidationError(ErrorMessages.MICROSERVICE_KNOWLEDGE_SYSTEM_FORBIDDEN)
  }
}

async function _loadCatalog (microserviceUuid, transaction) {
  const catalogRow = await MicroserviceModelManager.findOne({ microserviceUuid }, transaction)
  const itemRows = await MicroserviceModelItemManager.findAll({ microserviceUuid }, transaction)
  return CatalogContainer.catalogFromRows(catalogRow, itemRows)
}

async function _loadKnowledgeCatalog (microserviceUuid, transaction) {
  const catalogRow = await MicroserviceKnowledgeManager.findOne({ microserviceUuid }, transaction)
  const itemRows = await MicroserviceKnowledgeItemManager.findAll({ microserviceUuid }, transaction)
  return CatalogContainer.catalogFromRows(catalogRow, itemRows)
}

async function _loadTmpfs (microserviceUuid, transaction) {
  const rows = await MicroserviceTmpfsManager.findAll({ microserviceUuid }, transaction)
  return CatalogContainer.tmpfsFromRows(rows)
}

function _catalogMountContext (microserviceData, existing, volumeMappings, tmpfs) {
  return {
    volumeMappings: volumeMappings !== undefined ? volumeMappings : existing.volumeMappings,
    tmpfs: tmpfs !== undefined ? tmpfs : (microserviceData.tmpfs !== undefined ? microserviceData.tmpfs : existing.tmpfs)
  }
}

function _prepareCatalogAndContainerFields (microserviceData, existing = {}, volumeMappings, tmpfs) {
  CatalogContainer.validateContainerFields(microserviceData, existing)
  const mountContext = _catalogMountContext(microserviceData, existing, volumeMappings, tmpfs)
  const nextModels = microserviceData.models !== undefined
    ? CatalogContainer.normalizeCatalog(microserviceData.models)
    : existing.models
  const nextKnowledge = microserviceData.knowledge !== undefined
    ? CatalogContainer.normalizeCatalog(microserviceData.knowledge)
    : existing.knowledge
  if (microserviceData.models !== undefined) {
    CatalogContainer.validateCatalog(nextModels, {
      ...mountContext,
      otherCatalog: nextKnowledge,
      kind: 'model'
    })
  }
  if (microserviceData.knowledge !== undefined) {
    CatalogContainer.validateCatalog(nextKnowledge, {
      ...mountContext,
      otherCatalog: nextModels,
      kind: 'knowledge'
    })
  }
}

function _assignContainerColumns (target, microserviceData) {
  Object.assign(target, CatalogContainer.serializeContainerColumns(microserviceData))
}

async function _replaceEntrypoint (entrypoint, microserviceUuid, transaction) {
  await MicroserviceEntrypointManager.delete({ microserviceUuid }, transaction)
  if (!Array.isArray(entrypoint)) {
    return
  }
  for (const token of entrypoint) {
    await MicroserviceEntrypointManager.create({
      entrypoint: token,
      microserviceUuid
    }, transaction)
  }
}

async function _replaceDevices (devices, microserviceUuid, transaction) {
  await MicroserviceDeviceManager.delete({ microserviceUuid }, transaction)
  if (!Array.isArray(devices)) {
    return
  }
  for (const device of devices) {
    await MicroserviceDeviceManager.create({
      hostPath: device.hostPath,
      containerPath: device.containerPath,
      permissions: device.permissions || 'rwm',
      microserviceUuid
    }, transaction)
  }
}

async function _replaceTmpfs (tmpfs, microserviceUuid, transaction) {
  await MicroserviceTmpfsManager.delete({ microserviceUuid }, transaction)
  if (!Array.isArray(tmpfs)) {
    return
  }
  for (const entry of tmpfs) {
    await MicroserviceTmpfsManager.create({
      containerPath: entry.containerPath,
      size: entry.size,
      mode: entry.mode,
      microserviceUuid
    }, transaction)
  }
}

async function _replaceUlimits (ulimits, microserviceUuid, transaction) {
  await MicroserviceUlimitManager.delete({ microserviceUuid }, transaction)
  if (!ulimits || typeof ulimits !== 'object') {
    return
  }
  for (const [name, value] of Object.entries(ulimits)) {
    await MicroserviceUlimitManager.create({
      name,
      soft: value.soft,
      hard: value.hard,
      microserviceUuid
    }, transaction)
  }
}

async function _replaceCatalog (catalogInput, microserviceUuid, transaction) {
  await MicroserviceModelItemManager.delete({ microserviceUuid }, transaction)
  await MicroserviceModelManager.delete({ microserviceUuid }, transaction)
  const catalog = CatalogContainer.normalizeCatalog(catalogInput)
  if (CatalogContainer.isCatalogEmpty(catalog)) {
    return
  }
  await MicroserviceModelManager.create({
    bindPath: catalog.bindPath,
    permissions: catalog.permissions || 'ro',
    microserviceUuid
  }, transaction)
  for (const item of catalog.items) {
    await MicroserviceModelItemManager.create({
      name: item.name,
      microserviceUuid
    }, transaction)
  }
}

async function _replaceKnowledgeCatalog (catalogInput, microserviceUuid, transaction) {
  await MicroserviceKnowledgeItemManager.delete({ microserviceUuid }, transaction)
  await MicroserviceKnowledgeManager.delete({ microserviceUuid }, transaction)
  const catalog = CatalogContainer.normalizeCatalog(catalogInput)
  if (CatalogContainer.isCatalogEmpty(catalog)) {
    return
  }
  await MicroserviceKnowledgeManager.create({
    bindPath: catalog.bindPath,
    permissions: catalog.permissions || 'ro',
    microserviceUuid
  }, transaction)
  for (const item of catalog.items) {
    await MicroserviceKnowledgeItemManager.create({
      name: item.name,
      microserviceUuid
    }, transaction)
  }
}

async function _createContainerChildRows (microservice, microserviceData, transaction) {
  if (microserviceData.entrypoint !== undefined) {
    await _replaceEntrypoint(microserviceData.entrypoint, microservice.uuid, transaction)
  }
  if (microserviceData.devices !== undefined) {
    await _replaceDevices(microserviceData.devices, microservice.uuid, transaction)
  }
  if (microserviceData.tmpfs !== undefined) {
    await _replaceTmpfs(microserviceData.tmpfs, microservice.uuid, transaction)
  }
  if (microserviceData.ulimits !== undefined) {
    await _replaceUlimits(microserviceData.ulimits, microservice.uuid, transaction)
  }
  if (microserviceData.models !== undefined) {
    await _replaceCatalog(microserviceData.models, microservice.uuid, transaction)
  }
  if (microserviceData.knowledge !== undefined) {
    await _replaceKnowledgeCatalog(microserviceData.knowledge, microservice.uuid, transaction)
  }
}

async function _applyCatalogContainerUpdate (microserviceData, microservice, microserviceDataUpdate, fogUuid, transaction) {
  const volumeMappings = microserviceData.volumeMappings !== undefined
    ? microserviceData.volumeMappings
    : await VolumeMappingManager.findAll({ microserviceUuid: microservice.uuid }, transaction)
  const tmpfs = microserviceData.tmpfs !== undefined
    ? microserviceData.tmpfs
    : await _loadTmpfs(microservice.uuid, transaction)
  const existingCatalog = await _loadCatalog(microservice.uuid, transaction)
  const existingKnowledge = await _loadKnowledgeCatalog(microservice.uuid, transaction)
  microservice.models = existingCatalog
  microservice.knowledge = existingKnowledge
  _assertKnowledgeCatalogAllowed(microserviceData, microservice)
  _prepareCatalogAndContainerFields(microserviceData, microservice, volumeMappings, tmpfs)
  _assignContainerColumns(microserviceDataUpdate, microserviceData)
  const argv = CatalogContainer.resolveProcessArgv(microserviceData)
  if (argv !== undefined) {
    microserviceDataUpdate.cmd = argv
  }
  await _assertOciRegistryForImage(microserviceDataUpdate.registryId, transaction)
  if (microserviceData.models !== undefined) {
    const catalog = CatalogContainer.normalizeCatalog(microserviceData.models)
    await _assertCatalogModelsExist(catalog, transaction)
    await _autoAttachCatalogModels(fogUuid, catalog, transaction)
  }
  if (microserviceData.knowledge !== undefined) {
    const catalog = CatalogContainer.normalizeCatalog(microserviceData.knowledge)
    await _assertCatalogKnowledgeExist(catalog, transaction)
    await _autoAttachCatalogKnowledge(fogUuid, catalog, transaction)
  }
  await _createContainerChildRows(microservice, microserviceData, transaction)
}

function _isServiceAccountVolumeType (type) {
  return type === SERVICE_ACCOUNT_VOLUME_TYPE
}

function _buildServiceAccountVolumeMapping (microserviceName) {
  return {
    hostDestination: microserviceName,
    containerDestination: SERVICE_ACCOUNT_VOLUME_CONTAINER_DESTINATION,
    accessMode: SERVICE_ACCOUNT_VOLUME_ACCESS_MODE,
    type: SERVICE_ACCOUNT_VOLUME_TYPE
  }
}

function _stripUserServiceAccountVolumeMappings (volumeMappings) {
  if (!Array.isArray(volumeMappings)) {
    return
  }
  let writeIndex = 0
  for (let readIndex = 0; readIndex < volumeMappings.length; readIndex++) {
    const mapping = volumeMappings[readIndex]
    const type = mapping.type || VOLUME_MAPPING_DEFAULT
    if (!_isServiceAccountVolumeType(type)) {
      volumeMappings[writeIndex++] = mapping
    }
  }
  volumeMappings.length = writeIndex
}

async function _injectServiceAccountVolume (microservice, transaction) {
  const mapping = _buildServiceAccountVolumeMapping(microservice.name)

  const existing = await VolumeMappingManager.findOne({
    microserviceUuid: microservice.uuid,
    type: SERVICE_ACCOUNT_VOLUME_TYPE,
    containerDestination: SERVICE_ACCOUNT_VOLUME_CONTAINER_DESTINATION
  }, transaction)

  if (existing) {
    if (existing.hostDestination !== microservice.name) {
      await VolumeMappingManager.update(
        { uuid: existing.uuid },
        { hostDestination: microservice.name },
        transaction
      )
    }
    return { created: false, mapping: existing }
  }

  const createdMapping = await VolumeMappingManager.create({
    microserviceUuid: microservice.uuid,
    ...mapping
  }, transaction)
  return { created: true, mapping: createdMapping }
}

async function _normalizeMicroserviceNatsConfig (microserviceData, transaction, existingMicroservice = null) {
  if (Object.prototype.hasOwnProperty.call(microserviceData, 'natsAccess')) {
    throw new Errors.ValidationError('natsAccess must be provided under natsConfig.natsAccess')
  }
  const natsConfig = microserviceData.natsConfig || {}
  if (natsConfig.natsAccess !== undefined) {
    microserviceData.natsAccess = natsConfig.natsAccess
  } else if (existingMicroservice) {
    microserviceData.natsAccess = existingMicroservice.natsAccess
  }

  if (natsConfig.natsRule) {
    const rule = await NatsUserRuleManager.findOne({ name: natsConfig.natsRule }, transaction)
    if (!rule) {
      throw new Errors.ValidationError(`NATS user rule ${natsConfig.natsRule} does not exist`)
    }
    NatsRuleJwtValidation.assertUserRuleJwtEncodable(rule)
    microserviceData.natsRuleId = rule.id
  } else if (existingMicroservice && !Object.prototype.hasOwnProperty.call(natsConfig, 'natsRule')) {
    microserviceData.natsRuleId = existingMicroservice.natsRuleId
  }

  if (microserviceData.natsAccess === false) {
    microserviceData.natsRuleId = null
  }
}

function _identityOverlayFromRequest (request, existing = null) {
  const overlay = {}
  if (request.name !== undefined) {
    overlay.name = request.name
  } else if (existing?.name) {
    overlay.name = existing.name
  }
  if (request.application !== undefined) {
    overlay.application = request.application
  }
  if (request.iofogUuid !== undefined) {
    overlay.iofogUuid = request.iofogUuid
  } else if (existing?.iofogUuid && !request.agentName) {
    overlay.iofogUuid = existing.iofogUuid
  }
  if (request.agentName !== undefined) {
    overlay.agentName = request.agentName
  }
  return overlay
}

async function _applyMicroserviceTemplateOverlay (microserviceData, isCLI, transaction, existing = null) {
  if (!microserviceData.template || !microserviceData.template.name) {
    // A copy: a transaction that is tried again starts from the original request
    return { ...microserviceData }
  }

  const MicroserviceTemplateService = require('./microservice-template-service')
  const identity = _identityOverlayFromRequest(microserviceData, existing)
  const fromTemplate = await MicroserviceTemplateService.getMicroserviceDataFromTemplate(
    microserviceData.template,
    isCLI,
    transaction
  )
  return {
    ...fromTemplate,
    // A template describes the whole workload, so one without a role means the default role
    serviceAccount: fromTemplate.serviceAccount || {},
    ...identity
  }
}

async function createMicroserviceEndPoint (microserviceData, isCLI, transaction) {
  microserviceData = await _applyMicroserviceTemplateOverlay(microserviceData, isCLI, transaction)

  // API Retro compatibility
  if (!microserviceData.application) {
    microserviceData.application = microserviceData.flowId
  }
  await _normalizeMicroserviceNatsConfig(microserviceData, transaction)
  await Validator.validate(microserviceData, Validator.schemas.microserviceCreate)

  // find fog
  const fog = await _findFog(microserviceData, isCLI, transaction)
  if (!fog) {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.INVALID_IOFOG_UUID, microserviceData.iofogUuid || microserviceData.agentName))
  }

  // Set fog uuid for further reference
  microserviceData.iofogUuid = fog.uuid

  await _validateMicroserviceRuntime(microserviceData.runtime, fog, transaction)

  // validate images
  let catalogItem = null
  if (microserviceData.catalogItemId) {
    // validate catalog item
    catalogItem = await CatalogService.getCatalogItem(microserviceData.catalogItemId, isCLI, transaction)
    validateImagesAgainstCatalog(catalogItem, microserviceData.images || [])
    microserviceData.images = catalogItem.images
    _validateImageArch(microserviceData, fog, catalogItem.images)
    // use catalog item's registryId if it is set
    if (catalogItem.registryId) {
      microserviceData.registryId = catalogItem.registryId
    }
  } else {
    validateUniqueArchIds(microserviceData.images)
    _validateImageArch(microserviceData, fog, microserviceData.images)
  }

  if (!microserviceData.images || !microserviceData.images.length) {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.MICROSERVICE_DOES_NOT_HAVE_IMAGES, microserviceData.name))
  }

  await _assertOciRegistryForImage(microserviceData.registryId || 1, transaction)

  // validate extraHosts
  const extraHosts = await _validateExtraHosts(microserviceData, fog.uuid, transaction)

  await MicroservicePortService.validatePortMappings(microserviceData, transaction)

  _validateVolumeMappings(microserviceData.volumeMappings)

  _prepareCatalogAndContainerFields(microserviceData, {}, microserviceData.volumeMappings, microserviceData.tmpfs)
  _assertKnowledgeCatalogAllowed(microserviceData, { catalogItem })
  if (microserviceData.models !== undefined) {
    await _assertCatalogModelsExist(CatalogContainer.normalizeCatalog(microserviceData.models), transaction)
  }
  if (microserviceData.knowledge !== undefined) {
    await _assertCatalogKnowledgeExist(CatalogContainer.normalizeCatalog(microserviceData.knowledge), transaction)
  }

  const microservice = await _createMicroservice({ ...microserviceData, iofogUuid: fog.uuid }, isCLI, transaction)

  if (!microserviceData.catalogItemId) {
    await _createMicroserviceImages(microservice, microserviceData.images, transaction)
  }

  // const publicPorts = []
  // const proxyPorts = []
  if (microserviceData.ports) {
    for (const mapping of microserviceData.ports) {
      // const res = await MicroservicePortService.createPortMapping(microservice, mapping, transaction)
      await MicroservicePortService.createPortMapping(microservice, mapping, transaction)
      // if (res) {
      //   if (res.publicLinks) {
      //     publicPorts.push({
      //       internal: mapping.internal,
      //       external: mapping.external,
      //       publicLinks: res.publicLinks
      //     })
      //   } else if (res.proxy) {
      //     proxyPorts.push({
      //       internal: mapping.internal,
      //       external: mapping.external,
      //       proxy: res.proxy
      //     })
      //   }
      // }
    }
  }

  for (const extraHost of extraHosts) {
    await _createExtraHost(microservice, extraHost, transaction)
  }

  if (microserviceData.env) {
    for (const env of microserviceData.env) {
      await _createEnv(microservice, env, transaction)
    }
  }
  const createArgv = CatalogContainer.resolveProcessArgv(microserviceData)
  if (createArgv) {
    for (const arg of createArgv) {
      await _createArg(microservice, arg, transaction)
    }
  }
  if (microserviceData.cdiDevices) {
    for (const cdiDevices of microserviceData.cdiDevices) {
      await _createCdiDevices(microservice, cdiDevices, transaction)
    }
  }
  if (microserviceData.healthCheck) {
    const healthCheckData = {
      microserviceUuid: microservice.uuid,
      ..._processHealthCheckForDB(microserviceData.healthCheck)
    }
    await MicroserviceHealthCheckManager.create(healthCheckData, transaction)
  }
  if (microserviceData.capAdd) {
    for (const capAdd of microserviceData.capAdd) {
      await _createCapAdd(microservice, capAdd, transaction)
    }
  }
  if (microserviceData.capDrop) {
    for (const capDrop of microserviceData.capDrop) {
      await _createCapDrop(microservice, capDrop, transaction)
    }
  }
  if (microserviceData.volumeMappings) {
    await _createVolumeMappings(microservice, microserviceData.volumeMappings, transaction)
  }

  await _injectServiceAccountVolume(microservice, transaction)

  await _createContainerChildRows(microservice, microserviceData, transaction)

  if (microserviceData.models !== undefined) {
    await _autoAttachCatalogModels(fog.uuid, CatalogContainer.normalizeCatalog(microserviceData.models), transaction)
  }
  if (microserviceData.knowledge !== undefined) {
    await _autoAttachCatalogKnowledge(fog.uuid, CatalogContainer.normalizeCatalog(microserviceData.knowledge), transaction)
  }

  if (microserviceData.iofogUuid) {
    // Full create always reloads the microservice list on the agent.
    await _updateChangeTracking(false, microserviceData.iofogUuid, transaction)
  }

  await _createMicroserviceStatus(microservice, transaction)
  await _createMicroserviceExecStatus(microservice, transaction)

  // Create service account for microservice (always create, use default 'microservice' role if not specified)
  let roleRefName = null
  if (microserviceData.serviceAccount &&
      microserviceData.serviceAccount.roleRef &&
      microserviceData.serviceAccount.roleRef.name) {
    roleRefName = microserviceData.serviceAccount.roleRef.name
  }
  try {
    await _createOrUpdateServiceAccountForMicroservice(microservice.uuid, microservice.name, roleRefName, transaction)
  } catch (error) {
    logger.error(`Failed to create service account for microservice ${microservice.name}:`, error.message)
    throw error
  }

  if (microserviceData.natsAccess) {
    const app = await ApplicationManager.findOne({ id: microservice.applicationId }, transaction)
    if (!app || !app.natsAccess) {
      throw new Errors.ValidationError('Microservice natsAccess requires application natsAccess=true')
    }
    await _ensureNatsCredsForMicroservice(microservice, transaction)
  } else if (microservice.iofogUuid) {
    const app = await ApplicationManager.findOne({ id: microservice.applicationId }, transaction)
    if (app && app.natsAccess && !app.isSystem) {
      await NatsAuthService.enqueueNatsReconcileOutbox({
        reason: 'account-created',
        applicationId: app.id,
        fogUuids: [microservice.iofogUuid]
      }, transaction)
    }
  }

  const res = {
    uuid: microservice.uuid,
    name: microservice.name
  }
  // if (publicPorts.length) {
  //   res.publicPorts = publicPorts
  // }
  // if (proxyPorts.length) {
  //   res.proxies = proxyPorts
  // }

  return res
}

function _validateVolumeMappings (volumeMappings, options = {}) {
  _stripUserServiceAccountVolumeMappings(volumeMappings)
  if (volumeMappings) {
    for (const mapping of volumeMappings) {
      mapping.type = mapping.type || VOLUME_MAPPING_DEFAULT
      applyVolumeMappingScope(mapping, options)
      if (mapping.type === 'volumeMount') {
        if (!mapping.hostDestination || mapping.hostDestination === '') {
          throw new Errors.ValidationError('hostDestination is required when type is volumeMount')
        }
      }
    }
  }
}

async function _rejectsSharedVolumeScope (microservice, transaction) {
  if (microservice.isController) {
    return true
  }
  const app = await ApplicationManager.findOne({ id: microservice.applicationId }, transaction)
  return !!(app && app.isSystem === true)
}

function _validateKeyPath (data, keyPath, resourceName, resourceType, volumeMountName) {
  if (!keyPath || keyPath === '') {
    return true // No key path to validate
  }

  // ConfigMap and Secret keys are always flat - they're strings that can contain slashes
  // The key path can be:
  // 1. A full key name: "foo/bar/baz.conf" - maps to the file
  // 2. A prefix of a key: "foo" - maps to the directory containing keys starting with "foo/"
  // 3. A nested prefix: "foo/bar" - maps to the directory containing keys starting with "foo/bar/"
  //
  // For validation, we check if there's at least one key in the data that starts with the given keyPath
  // This allows mapping entire directories (prefixes) or specific files (exact match)

  // First, check for exact match (full file path)
  if (data[keyPath] !== undefined && data[keyPath] !== null) {
    return true // Exact key exists
  }

  // If no exact match, check if any key starts with the keyPath followed by '/'
  // This validates that the keyPath is a valid prefix for directory mapping
  // Handle trailing slash: if keyPath already ends with '/', use it as-is; otherwise add '/'
  const keyPathWithSlash = keyPath.endsWith('/') ? keyPath : keyPath + '/'
  const hasMatchingKey = Object.keys(data).some(key => key.startsWith(keyPathWithSlash))

  if (hasMatchingKey) {
    return true // Key path is a valid prefix for directory mapping
  }

  // No exact match and no keys with this prefix - key path is invalid
  if (resourceType === 'Secret') {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.SECRET_KEY_NOT_FOUND_IN_VOLUME_MOUNT, keyPath, resourceName, volumeMountName))
  } else {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.CONFIGMAP_KEY_NOT_FOUND_IN_VOLUME_MOUNT, keyPath, resourceName, volumeMountName))
  }
}

/**
 * Validates a volume mount reference when type is 'volumeMount'
 * @param {string} hostDestination - Volume mount reference in format: <volume-mount-name>/<optional-key-path>
 * @param {string} type - Volume mapping type ('volume', 'bind', or 'volumeMount')
 * @param {string} fogUuid - UUID of the fog node
 * @param {object} transaction - Database transaction
 * @returns {Promise<void>}
 */
async function _validateVolumeMountReference (hostDestination, type, fogUuid, transaction) {
  try {
    return await _validateVolumeMountReferenceInner(hostDestination, type, fogUuid, transaction)
  } catch (error) {
    if (!(error instanceof Errors.ValidationError)) {
      logger.error(`Volume mount reference validation failed (${hostDestination}, fog ${fogUuid}):`, error.message)
    }
    throw error
  }
}

async function _validateVolumeMountReferenceInner (hostDestination, type, fogUuid, transaction) {
  if (!hostDestination || typeof hostDestination !== 'string') {
    return // No validation needed if hostDestination is empty or not a string
  }

  // Check if type is volumeMount - only validate when explicitly using volumeMount type
  if (type !== 'volumeMount') {
    return // Not a volume mount reference, skip validation
  }

  // Parse the volume mount reference: <volume-mount-name>/<optional-key-path>
  // Format: "my-volume-mount" or "my-volume-mount/config/app.conf"
  if (!hostDestination || hostDestination === '') {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.INVALID_VOLUME_MOUNT_REFERENCE_FOR_VOLUME_MAPPING, 'Volume mount reference must include a volume mount name'))
  }

  // Split by '/' to separate volume mount name and optional key path
  const parts = hostDestination.split('/')
  const volumeMountName = parts[0]
  const keyPath = parts.length > 1 ? parts.slice(1).join('/') : null

  if (!volumeMountName || volumeMountName === '') {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.INVALID_VOLUME_MOUNT_REFERENCE_FOR_VOLUME_MAPPING, 'Volume mount name cannot be empty'))
  }

  // Validate volume mount exists
  let volumeMount
  try {
    volumeMount = await VolumeMountService.getVolumeMountEndpoint(volumeMountName, transaction)
  } catch (error) {
    if (error instanceof Errors.NotFoundError) {
      throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.VOLUME_MOUNT_NOT_FOUND, volumeMountName))
    }
    logger.error(`Failed to load volume mount ${volumeMountName}:`, error.message)
    throw error
  }

  // If key path is provided, validate it exists in the secret/configmap
  if (keyPath && keyPath !== '') {
    if (volumeMount.secretName) {
      const secret = await SecretManager.getSecret(volumeMount.secretName, transaction)
      if (!secret) {
        throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.SECRET_NOT_FOUND, volumeMount.secretName))
      }
      _validateKeyPath(secret.data, keyPath, volumeMount.secretName, 'Secret', volumeMountName)
    } else if (volumeMount.configMapName) {
      const configMap = await ConfigMapManager.getConfigMap(volumeMount.configMapName, transaction)
      if (!configMap) {
        throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.CONFIGMAP_NOT_FOUND, volumeMount.configMapName))
      }
      _validateKeyPath(configMap.data, keyPath, volumeMount.configMapName, 'ConfigMap', volumeMountName)
    } else {
      throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.INVALID_VOLUME_MOUNT_REFERENCE_FOR_VOLUME_MAPPING, `Volume mount ${volumeMountName} does not have a secret or configmap associated`))
    }
  }

  // Check if volume mount is linked to the fog node
  let linkedFogUuids
  try {
    linkedFogUuids = await VolumeMountService.findVolumeMountedFogNodes(volumeMountName, transaction)
  } catch (error) {
    logger.error(`Failed to find fog nodes linked to volume mount ${volumeMountName}:`, error.message)
    throw error
  }

  // If fog node is not linked, link it
  if (!linkedFogUuids.includes(fogUuid)) {
    try {
      await VolumeMountService.linkVolumeMountEndpoint(volumeMountName, [fogUuid], transaction)
    } catch (error) {
      logger.error(`Failed to link volume mount ${volumeMountName} to fog node ${fogUuid}:`, error.message)
      throw new Errors.ValidationError(`Failed to link volume mount ${volumeMountName} to fog node: ${error.message}`)
    }
  }
}

async function _updateRelatedExtraHostTargetFog (extraHost, newFogUuid, transaction) {
  const fog = await FogManager.findOne({ uuid: newFogUuid }, transaction)
  if (!fog) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_IOFOG_UUID, newFogUuid))
  }
  extraHost.targetFogUuid = fog.uuid
  extraHost.value = fog.host
  await extraHost.save({ transaction })
  // Update tracking change for microservice
  await MicroserviceExtraHostManager.updateOriginMicroserviceChangeTracking(extraHost, transaction)
}

async function _updateRelatedExtraHosts (updatedMicroservice, transaction) {
  const extraHosts = await MicroserviceExtraHostManager.findAll({ targetMicroserviceUuid: updatedMicroservice.uuid }, transaction)
  for (const extraHost of extraHosts) {
    // if (!extraHost.publicPort) {
    //   // Local port, update target fog and host if microservice moved
    //   if (extraHost.targetFogUuid !== updatedMicroservice.iofogUuid) {
    //     await _updateRelatedExtraHostTargetFog(extraHost, updatedMicroservice.iofogUuid, transaction)
    //   }
    // }
    // Local port, update target fog and host if microservice moved
    if (extraHost.targetFogUuid !== updatedMicroservice.iofogUuid) {
      await _updateRelatedExtraHostTargetFog(extraHost, updatedMicroservice.iofogUuid, transaction)
    }
  }
}

/** Loads the child rows of the fields that an update contains. */
async function _loadStoredWorkload (microservice, microserviceData, transaction) {
  const managers = {
    env: MicroserviceEnvManager,
    volumeMappings: VolumeMappingManager,
    extraHosts: MicroserviceExtraHostManager,
    cdiDevices: MicroserviceCdiDevManager,
    capAdd: MicroserviceCapAddManager,
    capDrop: MicroserviceCapDropManager,
    healthCheck: MicroserviceHealthCheckManager,
    entrypoint: MicroserviceEntrypointManager,
    devices: MicroserviceDeviceManager,
    tmpfs: MicroserviceTmpfsManager,
    ulimits: MicroserviceUlimitManager
  }
  const where = { microserviceUuid: microservice.uuid }
  const stored = {}
  for (const [field, manager] of Object.entries(managers)) {
    if (microserviceData[field] !== undefined) {
      stored[field] = CatalogContainer.sortRowsById(await manager.findAll(where, transaction))
    }
  }
  if (CatalogContainer.resolveProcessArgv(microserviceData) !== undefined) {
    stored.cmd = await MicroserviceArgManager.findAll(where, transaction)
  }
  if (microserviceData.ports !== undefined) {
    stored.ports = CatalogContainer.sortRowsById(await MicroservicePortService.getPortMappings(microservice.uuid, transaction))
  }
  return stored
}

/** Controller adds these itself, so they are not part of what an update describes. */
function _withoutManagedEnv (env, microservice) {
  if (!microservice.natsCredsSecretName) {
    return env
  }
  const managedKeys = [NATS_CREDS_PATH_ENV, NATS_SERVER_URL_ENV, NATS_CA_PATH_ENV]
  return env.filter((it) => !managedKeys.includes(it.key))
}

function _withoutManagedVolumeMappings (volumeMappings, microservice) {
  return volumeMappings.filter((mapping) => {
    if (_isServiceAccountVolumeType(mapping.type)) {
      return false
    }
    const isCredsMount = mapping.hostDestination === microservice.natsCredsSecretName &&
      mapping.containerDestination === NATS_CREDS_MOUNT_DIR
    const isCaMount = mapping.hostDestination === NatsCaService.CA_RESOURCE_NAME &&
      mapping.containerDestination === NatsCaService.CA_MOUNT_DIR
    return !(microservice.natsCredsSecretName && mapping.type === 'volumeMount' && (isCredsMount || isCaMount))
  })
}

/** Tells which child rows an update changes. A field that is not in the update is no change. */
function _findChangedRelations (microservice, stored, update) {
  return {
    ports: !!update.ports && MicroserviceChanges.portsChanged(update.ports, stored.ports),
    env: !!update.env && MicroserviceChanges.envChanged(
      _withoutManagedEnv(update.env, microservice),
      _withoutManagedEnv(stored.env, microservice)
    ),
    volumeMappings: !!update.volumeMappings && MicroserviceChanges.volumeMappingsChanged(
      _withoutManagedVolumeMappings(update.volumeMappings, microservice),
      _withoutManagedVolumeMappings(stored.volumeMappings, microservice)
    ),
    extraHosts: !!update.extraHosts && MicroserviceChanges.extraHostsChanged(update.extraHosts, stored.extraHosts),
    healthCheck: !!update.healthCheck &&
      MicroserviceChanges.healthCheckChanged(_processHealthCheckForDB(update.healthCheck), stored.healthCheck[0]),
    ...Object.fromEntries(['cdiDevices', 'capAdd', 'capDrop'].map((field) => [
      field,
      !!update[field] && MicroserviceChanges.listChanged(
        update[field],
        CatalogContainer.tokensFromRows(stored[field], field)
      )
    ]))
  }
}

/**
 * A changed config is no reason: the agent hands it to the running container.
 * A move is one, because the new agent can still have an old container from before an earlier move.
 */
function _workloadFieldsRequireRebuild (microserviceData, update, microservice, stored) {
  const scalarKeys = [
    'hostNetworkMode', 'isPrivileged', 'pidMode', 'ipcMode', 'cpuSetCpus', 'memoryLimit',
    'runAsUser', 'platform', 'runtime', 'logSize', 'schedule', 'registryId', 'iofogUuid'
  ]
  return scalarKeys.some((key) => MicroserviceChanges.scalarChanged(update[key], microservice[key])) ||
    MicroserviceChanges.annotationsChanged(update.annotations, microservice.annotations) ||
    (update.natsAccess !== undefined && !!update.natsAccess !== !!microservice.natsAccess) ||
    MicroserviceChanges.scalarChanged(update.natsRuleId, microservice.natsRuleId) ||
    CatalogContainer.containerFieldsRequireRebuild(microserviceData, microservice, stored)
}

async function updateSystemMicroserviceEndPoint (microserviceUuid, microserviceData, isCLI, transaction, changeTrackingEnabled = true) {
  await Validator.validate(microserviceData, Validator.schemas.microserviceUpdate)
  _validateMicroserviceSchedule(microserviceData.schedule, true)
  let needStatusReset = false
  const query = isCLI
    ? {
        uuid: microserviceUuid
      }
    : {
        uuid: microserviceUuid
      }

  const newFog = await _findFogForUpdate(microserviceData, isCLI, transaction)
  const config = _validateMicroserviceConfig(microserviceData.config)

  const annotations = _validateMicroserviceAnnotations(microserviceData.annotations)

  // const newFog = await _findFog(microserviceData, isCLI, transaction) || {}
  const microserviceToUpdate = {
    name: microserviceData.name,
    config,
    annotations,
    images: microserviceData.images,
    catalogItemId: microserviceData.catalogItemId,
    rebuild: microserviceData.rebuild,
    iofogUuid: newFog.uuid,
    hostNetworkMode: microserviceData.hostNetworkMode,
    isPrivileged: microserviceData.isPrivileged,
    cpuSetCpus: microserviceData.cpuSetCpus,
    memoryLimit: microserviceData.memoryLimit,
    schedule: microserviceData.schedule,
    pidMode: microserviceData.pidMode,
    ipcMode: microserviceData.ipcMode,
    cdiDevices: microserviceData.cdiDevices,
    capAdd: microserviceData.capAdd,
    capDrop: microserviceData.capDrop,
    runAsUser: microserviceData.runAsUser,
    platform: microserviceData.platform,
    runtime: microserviceData.runtime,
    logSize: _logSizeForUpdate(microserviceData.logSize),
    registryId: microserviceData.registryId,
    volumeMappings: microserviceData.volumeMappings,
    env: microserviceData.env,
    cmd: microserviceData.cmd,
    ports: microserviceData.ports,
    healthCheck: microserviceData.healthCheck
  }

  const microserviceDataUpdate = AppHelper.deleteUndefinedFields(microserviceToUpdate)

  const microservice = await MicroserviceManager.findOneWithCategory(query, transaction)

  const microserviceImages = await CatalogItemImageManager.findAll({
    microservice_uuid: microserviceUuid
  }, transaction)

  if (!microservice) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_MICROSERVICE_UUID, microserviceUuid))
  }
  // validate extraHosts
  const extraHosts = microserviceData.extraHosts
    ? await _validateExtraHosts(microserviceData, newFog.uuid || microservice.iofogUuid, transaction)
    : null
  // Read before the first write below, to tell which fields the update changes
  const stored = await _loadStoredWorkload(microservice, microserviceData, transaction)
  const env = microserviceDataUpdate.env
    ? await _buildEnvRecords(microserviceDataUpdate.env, microserviceUuid, transaction)
    : undefined
  const changed = _findChangedRelations(microservice, stored, { ...microserviceDataUpdate, env, extraHosts })
  if (microservice.isController) {
    microserviceDataUpdate.schedule = 0
  }
  if (microserviceDataUpdate.name && microserviceDataUpdate.name !== microservice.name) {
    throw new Errors.ValidationError('Microservice Resource Name is immutable')
  }
  if (microserviceDataUpdate.registryId) {
    const registry = await RegistryManager.findOne({ id: microserviceDataUpdate.registryId }, transaction)
    if (!registry) {
      throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_REGISTRY_ID, microserviceDataUpdate.registryId))
    }
  } else {
    microserviceDataUpdate.registryId = microservice.registryId
  }

  await _applyCatalogContainerUpdate(
    microserviceData,
    microservice,
    microserviceDataUpdate,
    microserviceDataUpdate.iofogUuid || microservice.iofogUuid,
    transaction
  )

  if (changed.ports) {
    await _updateSystemPorts(microserviceDataUpdate.ports, microservice, transaction)
  }

  if (microserviceDataUpdate.iofogUuid && microservice.iofogUuid !== microserviceDataUpdate.iofogUuid) {
    // Moving to new agent
    // make sure all ports are available
    const ports = await microservice.getPorts({ transaction })
    const data = {
      ports: [],
      iofogUuid: microserviceDataUpdate.iofogUuid
    }

    for (const port of ports) {
      data.ports.push({
        internal: port.portInternal,
        external: port.portExternal
      })
    }

    if (data.ports.length) {
      await MicroservicePortService.validatePortMappings(data, transaction)
    }
    needStatusReset = true
  }

  // Validate images vs catalog item

  const iofogUuid = microserviceDataUpdate.iofogUuid || microservice.iofogUuid
  if (microserviceDataUpdate.catalogItemId) {
    const catalogItem = await CatalogService.getSystemCatalogItem(microserviceDataUpdate.catalogItemId, isCLI, transaction)
    validateImagesAgainstCatalog(catalogItem, microserviceDataUpdate.images || [])
    if (microserviceDataUpdate.catalogItemId !== undefined && microserviceDataUpdate.catalogItemId !== microservice.catalogItemId) {
      // Catalog item changed or removed, set rebuild flag
      microserviceDataUpdate.rebuild = true
      // If catalog item is set, set registry and msvc images
      if (microserviceDataUpdate.catalogItemId) {
        await _deleteImages(microserviceUuid, transaction)
        microserviceDataUpdate.registryId = catalogItem.registryId || 1
      }
    } else {
      // use catalog item's registryId if it is set
      if (catalogItem.registryId) {
        microserviceDataUpdate.registryId = catalogItem.registryId
      }
    }
  } else if (!microservice.catalogItemId && microserviceDataUpdate.images && microserviceDataUpdate.images.length === 0) {
    // No catalog, and no image
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.MICROSERVICE_DOES_NOT_HAVE_IMAGES, microserviceData.name))
  } else if (microserviceDataUpdate.images && microserviceDataUpdate.images.length > 0 && !_checkIfMicroserviceImagesAreEqual(microserviceDataUpdate.images, microserviceImages)) {
    // No catalog, and images
    await _updateImages(microserviceDataUpdate.images, microserviceUuid, transaction)
    // Images updated, set rebuild flag to true
    microserviceDataUpdate.rebuild = true
  }

  if (microserviceDataUpdate.name) {
    await _checkForDuplicateName(microserviceDataUpdate.name, { id: microserviceUuid }, microservice.applicationId || microservice.application, transaction)
  }

  // validate fog node
  if (iofogUuid) {
    const fog = await FogManager.findOne({ uuid: iofogUuid }, transaction)
    if (!fog || fog.length === 0) {
      throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_IOFOG_UUID, iofogUuid))
    }

    // Validate image type
    let images = []
    if (microserviceDataUpdate.catalogItemId) {
      const catalogItem = await CatalogService.getSystemCatalogItem(microserviceDataUpdate.catalogItemId, isCLI, transaction)
      images = catalogItem.images
    } else if (microserviceDataUpdate.images) {
      images = microserviceDataUpdate.images
    } else if (microservice.catalogItemId) {
      const catalogItem = await CatalogService.getSystemCatalogItem(microservice.catalogItemId, isCLI, transaction)
      images = catalogItem.images
    } else {
      images = await microservice.getImages({ transaction })
    }
    _validateImageArch(microserviceData, fog, images)
    const shouldValidateRuntime = microserviceDataUpdate.runtime !== undefined ||
      (microserviceDataUpdate.iofogUuid && microserviceDataUpdate.iofogUuid !== microservice.iofogUuid)
    if (shouldValidateRuntime) {
      const runtimeToValidate = microserviceDataUpdate.runtime !== undefined
        ? microserviceDataUpdate.runtime
        : microservice.runtime
      await _validateMicroserviceRuntime(runtimeToValidate, fog, transaction)
    }
  }

  // Without a reason to rebuild, the flag stays as it is: the agent may not have read an earlier request yet
  if (microserviceDataUpdate.rebuild || Object.values(changed).some(Boolean) ||
      _workloadFieldsRequireRebuild(microserviceData, microserviceDataUpdate, microservice, stored)) {
    microserviceDataUpdate.rebuild = true
  } else {
    delete microserviceDataUpdate.rebuild
  }
  const updatedMicroservice = await MicroserviceManager.updateAndFind(query, microserviceDataUpdate, transaction)

  if (extraHosts) {
    await _updateExtraHosts(extraHosts, microserviceUuid, transaction)
  }

  // Update extra hosts that reference this microservice
  await _updateRelatedExtraHosts(updatedMicroservice, transaction)

  if (microserviceDataUpdate.volumeMappings) {
    await _updateVolumeMappings(microserviceDataUpdate.volumeMappings, microserviceUuid, changed.volumeMappings, transaction)
  } else if (microserviceDataUpdate.name && microserviceDataUpdate.name !== microservice.name) {
    await _injectServiceAccountVolume(
      { uuid: microserviceUuid, name: microserviceDataUpdate.name },
      transaction
    )
  }

  if (changed.env) {
    await _updateEnv(env, microserviceUuid, transaction)
  }

  if (microserviceDataUpdate.cmd) {
    await _updateArg(microserviceDataUpdate.cmd, microserviceUuid, transaction)
  }

  if (microserviceDataUpdate.cdiDevices) {
    await _updateCdiDevices(microserviceDataUpdate.cdiDevices, microserviceUuid, transaction)
  }

  if (microserviceDataUpdate.capAdd) {
    await _updateCapAdd(microserviceDataUpdate.capAdd, microserviceUuid, transaction)
  }

  if (microserviceDataUpdate.healthCheck) {
    await MicroserviceHealthCheckManager.delete({
      microserviceUuid: microservice.uuid
    }, transaction)
    const healthCheckData = {
      microserviceUuid: microservice.uuid,
      ..._processHealthCheckForDB(microserviceDataUpdate.healthCheck)
    }
    if (healthCheckData.test && healthCheckData.test.length > 0) {
      await MicroserviceHealthCheckManager.create(healthCheckData, transaction)
    }
  }

  if (microserviceDataUpdate.capDrop) {
    await _updateCapDrop(microserviceDataUpdate.capDrop, microserviceUuid, transaction)
  }

  if (needStatusReset) {
    const microserviceStatus = {
      status: MicroserviceStates.QUEUED,
      operatingDuration: 0,
      startTime: 0,
      cpuUsage: 0,
      memoryUsage: 0,
      containerId: '',
      percentage: 0,
      errorMessage: '',
      imagePullStatus: ''
    }
    await MicroserviceStatusManager.update({
      microserviceUuid: microservice.uuid
    }, microserviceStatus, transaction)
  }

  const microserviceName = updatedMicroservice.name || microservice.name

  try {
    await _updateServiceAccountForMicroservice(updatedMicroservice.uuid, microserviceName, microserviceData.serviceAccount, transaction)
  } catch (error) {
    logger.error(`Failed to update service account for microservice ${microserviceName}:`, error.message)
    throw error
  }

  if (changeTrackingEnabled) {
    await _updateChangeTracking(true, microservice.iofogUuid, transaction)
    await _updateChangeTracking(true, updatedMicroservice.iofogUuid, transaction)
  } else {
    return {
      microserviceIofogUuid: microservice.iofogUuid,
      updatedMicroserviceIofogUuid: updatedMicroservice.iofogUuid
    }
  }
}

async function updateMicroserviceEndPoint (microserviceUuid, microserviceData, isCLI, transaction, changeTrackingEnabled = true) {
  const current = await MicroserviceManager.findOne({ uuid: microserviceUuid }, transaction)
  microserviceData = await _applyMicroserviceTemplateOverlay(microserviceData, isCLI, transaction, current)
  await _normalizeMicroserviceNatsConfig(microserviceData, transaction, current)
  await Validator.validate(microserviceData, Validator.schemas.microserviceUpdate)
  let needStatusReset = false
  const query = isCLI
    ? {
        uuid: microserviceUuid
      }
    : {
        uuid: microserviceUuid
      }

  const newFog = await _findFogForUpdate(microserviceData, isCLI, transaction)
  const config = _validateMicroserviceConfig(microserviceData.config)

  const annotations = _validateMicroserviceAnnotations(microserviceData.annotations)

  // const newFog = await _findFog(microserviceData, isCLI, transaction) || {}
  const microserviceToUpdate = {
    name: microserviceData.name,
    config,
    annotations,
    images: microserviceData.images,
    catalogItemId: microserviceData.catalogItemId,
    rebuild: microserviceData.rebuild,
    iofogUuid: newFog.uuid,
    hostNetworkMode: microserviceData.hostNetworkMode,
    isPrivileged: microserviceData.isPrivileged,
    cpuSetCpus: microserviceData.cpuSetCpus,
    memoryLimit: microserviceData.memoryLimit,
    schedule: microserviceData.schedule,
    pidMode: microserviceData.pidMode,
    ipcMode: microserviceData.ipcMode,
    cdiDevices: microserviceData.cdiDevices,
    capAdd: microserviceData.capAdd,
    capDrop: microserviceData.capDrop,
    runAsUser: microserviceData.runAsUser,
    platform: microserviceData.platform,
    runtime: microserviceData.runtime,
    logSize: _logSizeForUpdate(microserviceData.logSize),
    registryId: microserviceData.registryId,
    volumeMappings: microserviceData.volumeMappings,
    env: microserviceData.env,
    cmd: microserviceData.cmd,
    ports: microserviceData.ports,
    healthCheck: microserviceData.healthCheck,
    natsAccess: microserviceData.natsAccess,
    natsRuleId: microserviceData.natsRuleId
  }

  const microserviceDataUpdate = AppHelper.deleteUndefinedFields(microserviceToUpdate)

  const microservice = await MicroserviceManager.findOneWithCategory(query, transaction)

  const microserviceImages = await CatalogItemImageManager.findAll({
    microservice_uuid: microserviceUuid
  }, transaction)

  if (!microservice) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_MICROSERVICE_UUID, microserviceUuid))
  }
  // validate extraHosts
  const extraHosts = microserviceData.extraHosts
    ? await _validateExtraHosts(microserviceData, newFog.uuid || microservice.iofogUuid, transaction)
    : null
  // Read before the first write below, to tell which fields the update changes
  const stored = await _loadStoredWorkload(microservice, microserviceData, transaction)
  const env = microserviceDataUpdate.env
    ? await _buildEnvRecords(microserviceDataUpdate.env, microserviceUuid, transaction)
    : undefined
  const changed = _findChangedRelations(microservice, stored, { ...microserviceDataUpdate, env, extraHosts })
  const application = await ApplicationManager.findOne({ id: microservice.applicationId }, transaction)
  if (microserviceDataUpdate.natsAccess === true && (!application || !application.natsAccess)) {
    throw new Errors.ValidationError('Microservice natsAccess requires application natsAccess=true')
  }
  if (microserviceDataUpdate.name && microserviceDataUpdate.name !== microservice.name) {
    throw new Errors.ValidationError('Microservice Resource Name is immutable')
  }
  if (microserviceDataUpdate.registryId) {
    const registry = await RegistryManager.findOne({ id: microserviceDataUpdate.registryId }, transaction)
    if (!registry) {
      throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_REGISTRY_ID, microserviceDataUpdate.registryId))
    }
  } else {
    microserviceDataUpdate.registryId = microservice.registryId
  }

  if (changed.ports) {
    await _updatePorts(microserviceDataUpdate.ports, microservice, transaction)
  }

  if (microserviceDataUpdate.iofogUuid && microservice.iofogUuid !== microserviceDataUpdate.iofogUuid) {
    // Moving to new agent
    // make sure all ports are available
    const ports = await microservice.getPorts({ transaction })
    const data = {
      ports: [],
      iofogUuid: microserviceDataUpdate.iofogUuid
    }

    for (const port of ports) {
      data.ports.push({
        internal: port.portInternal,
        external: port.portExternal
      })
    }

    if (data.ports.length) {
      await MicroservicePortService.validatePortMappings(data, transaction)
    }
    needStatusReset = true
  }

  if (microservice.catalogItem && microservice.catalogItem.category === 'SYSTEM') {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.SYSTEM_MICROSERVICE_UPDATE, microserviceUuid))
  }
  if (microservice.isController) {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.SYSTEM_MICROSERVICE_UPDATE, microserviceUuid))
  }

  _validateMicroserviceSchedule(microserviceDataUpdate.schedule, false)

  // Validate images vs catalog item

  const iofogUuid = microserviceDataUpdate.iofogUuid || microservice.iofogUuid
  if (microserviceDataUpdate.catalogItemId) {
    const catalogItem = await CatalogService.getCatalogItem(microserviceDataUpdate.catalogItemId, isCLI, transaction)
    validateImagesAgainstCatalog(catalogItem, microserviceDataUpdate.images || [])
    if (microserviceDataUpdate.catalogItemId !== undefined && microserviceDataUpdate.catalogItemId !== microservice.catalogItemId) {
      // Catalog item changed or removed, set rebuild flag
      microserviceDataUpdate.rebuild = true
      // If catalog item is set, set registry and msvc images
      if (microserviceDataUpdate.catalogItemId) {
        await _deleteImages(microserviceUuid, transaction)
        microserviceDataUpdate.registryId = catalogItem.registryId || 1
      }
    } else {
      // use catalog item's registryId if it is set
      if (catalogItem.registryId) {
        microserviceDataUpdate.registryId = catalogItem.registryId
      }
    }
  } else if (!microservice.catalogItemId && microserviceDataUpdate.images && microserviceDataUpdate.images.length === 0) {
    // No catalog, and no image
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.MICROSERVICE_DOES_NOT_HAVE_IMAGES, microserviceData.name))
  } else if (microserviceDataUpdate.images && microserviceDataUpdate.images.length > 0 && !_checkIfMicroserviceImagesAreEqual(microserviceDataUpdate.images, microserviceImages)) {
    // No catalog, and images
    await _updateImages(microserviceDataUpdate.images, microserviceUuid, transaction)
    // Images updated, set rebuild flag to true
    microserviceDataUpdate.rebuild = true
  }

  if (microserviceDataUpdate.name) {
    await _checkForDuplicateName(microserviceDataUpdate.name, { id: microserviceUuid }, microservice.applicationId || microservice.application, transaction)
  }

  // validate fog node
  if (iofogUuid) {
    const fog = await FogManager.findOne({ uuid: iofogUuid }, transaction)
    if (!fog || fog.length === 0) {
      throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_IOFOG_UUID, iofogUuid))
    }

    // Validate image type
    let images = []
    if (microserviceDataUpdate.catalogItemId) {
      const catalogItem = await CatalogService.getCatalogItem(microserviceDataUpdate.catalogItemId, isCLI, transaction)
      images = catalogItem.images
    } else if (microserviceDataUpdate.images) {
      images = microserviceDataUpdate.images
    } else if (microservice.catalogItemId) {
      const catalogItem = await CatalogService.getCatalogItem(microservice.catalogItemId, isCLI, transaction)
      images = catalogItem.images
    } else {
      images = await microservice.getImages({ transaction })
    }
    _validateImageArch(microserviceData, fog, images)
    const shouldValidateRuntime = microserviceDataUpdate.runtime !== undefined ||
      (microserviceDataUpdate.iofogUuid && microserviceDataUpdate.iofogUuid !== microservice.iofogUuid)
    if (shouldValidateRuntime) {
      const runtimeToValidate = microserviceDataUpdate.runtime !== undefined
        ? microserviceDataUpdate.runtime
        : microservice.runtime
      await _validateMicroserviceRuntime(runtimeToValidate, fog, transaction)
    }
  }

  await _applyCatalogContainerUpdate(
    microserviceData,
    microservice,
    microserviceDataUpdate,
    microserviceDataUpdate.iofogUuid || microservice.iofogUuid,
    transaction
  )

  // Without a reason to rebuild, the flag stays as it is: the agent may not have read an earlier request yet
  if (microserviceDataUpdate.rebuild || Object.values(changed).some(Boolean) ||
      _workloadFieldsRequireRebuild(microserviceData, microserviceDataUpdate, microservice, stored)) {
    microserviceDataUpdate.rebuild = true
  } else {
    delete microserviceDataUpdate.rebuild
  }
  const updatedMicroservice = await MicroserviceManager.updateAndFind(query, microserviceDataUpdate, transaction)

  if (extraHosts) {
    await _updateExtraHosts(extraHosts, microserviceUuid, transaction)
  }

  // Update extra hosts that reference this microservice
  await _updateRelatedExtraHosts(updatedMicroservice, transaction)

  if (microserviceDataUpdate.volumeMappings) {
    await _updateVolumeMappings(microserviceDataUpdate.volumeMappings, microserviceUuid, changed.volumeMappings, transaction)
  } else if (microserviceDataUpdate.name && microserviceDataUpdate.name !== microservice.name) {
    await _injectServiceAccountVolume(
      { uuid: microserviceUuid, name: microserviceDataUpdate.name },
      transaction
    )
  }

  if (changed.env) {
    await _updateEnv(env, microserviceUuid, transaction)
  }

  if (microserviceDataUpdate.cmd) {
    await _updateArg(microserviceDataUpdate.cmd, microserviceUuid, transaction)
  }

  if (microserviceDataUpdate.cdiDevices) {
    await _updateCdiDevices(microserviceDataUpdate.cdiDevices, microserviceUuid, transaction)
  }

  if (microserviceDataUpdate.capAdd) {
    await _updateCapAdd(microserviceDataUpdate.capAdd, microserviceUuid, transaction)
  }

  if (microserviceDataUpdate.healthCheck) {
    await MicroserviceHealthCheckManager.delete({
      microserviceUuid: microservice.uuid
    }, transaction)
    const healthCheckData = {
      microserviceUuid: microservice.uuid,
      ..._processHealthCheckForDB(microserviceDataUpdate.healthCheck)
    }
    if (healthCheckData.test && healthCheckData.test.length > 0) {
      await MicroserviceHealthCheckManager.create(healthCheckData, transaction)
    }
  }

  if (microserviceDataUpdate.capDrop) {
    await _updateCapDrop(microserviceDataUpdate.capDrop, microserviceUuid, transaction)
  }

  const existingService = await ServiceManager.findOne({ type: 'microservice', resource: microservice.uuid }, transaction)
  if (microserviceDataUpdate.iofogUuid && microserviceDataUpdate.iofogUuid !== microservice.iofogUuid && existingService) {
    await ServiceServices.moveMicroserviceTcpBridgeToNewFog(existingService, microserviceDataUpdate.iofogUuid, microservice.iofogUuid, transaction)
  }

  // Update tags
  if (needStatusReset) {
    const microserviceStatus = {
      status: MicroserviceStates.QUEUED,
      operatingDuration: 0,
      startTime: 0,
      cpuUsage: 0,
      memoryUsage: 0,
      containerId: '',
      percentage: 0,
      errorMessage: '',
      imagePullStatus: ''
    }
    await MicroserviceStatusManager.update({
      microserviceUuid: microservice.uuid
    }, microserviceStatus, transaction)
  }

  const microserviceName = updatedMicroservice.name || microservice.name

  try {
    await _updateServiceAccountForMicroservice(updatedMicroservice.uuid, microserviceName, microserviceData.serviceAccount, transaction)
  } catch (error) {
    logger.error(`Failed to update service account for system microservice ${microserviceName}:`, error.message)
    throw error
  }

  const natsAccessInPatch = Object.prototype.hasOwnProperty.call(microserviceData, 'natsAccess')
  const shouldEnableNats = natsAccessInPatch && microserviceData.natsAccess === true && !microservice.natsAccess
  const shouldDisableNats = natsAccessInPatch && microserviceData.natsAccess === false && microservice.natsAccess
  const natsRuleChanged = Object.prototype.hasOwnProperty.call(microserviceData, 'natsRuleId') &&
    microserviceData.natsRuleId !== microservice.natsRuleId

  if (shouldDisableNats) {
    await _detachNatsCredsForMicroservice(microservice, transaction)
    await NatsAuthService.revokeMicroserviceUser(microservice.uuid, transaction)
  } else if (microservice.natsAccess || shouldEnableNats) {
    if (natsRuleChanged || shouldEnableNats) {
      const mutationKind = shouldEnableNats ? 'access-enable' : 'rule-change'
      await NatsAuthService.reissueUserForMicroservice(updatedMicroservice.uuid, transaction, { mutationKind })
    }
    await _ensureNatsCredsForMicroservice(updatedMicroservice, transaction)
  }

  const previousFogUuid = microservice.iofogUuid
  const nextFogUuid = updatedMicroservice && updatedMicroservice.iofogUuid
  if (previousFogUuid !== nextFogUuid && (previousFogUuid || nextFogUuid)) {
    const application = await ApplicationManager.findOne({ id: microservice.applicationId }, transaction)
    if (application && application.natsAccess && !application.isSystem) {
      await NatsAuthService.enqueueNatsReconcileOutbox({
        reason: 'account-created',
        applicationId: application.id,
        fogUuids: [previousFogUuid, nextFogUuid].filter(Boolean)
      }, transaction)
    }
  }

  if (changeTrackingEnabled) {
    await _updateChangeTracking(true, microservice.iofogUuid, transaction)
    await _updateChangeTracking(true, updatedMicroservice.iofogUuid, transaction)
    if (microserviceData.knowledge !== undefined) {
      await _flagMicroserviceKnowledge(microservice.iofogUuid, transaction)
      if (updatedMicroservice.iofogUuid !== microservice.iofogUuid) {
        await _flagMicroserviceKnowledge(updatedMicroservice.iofogUuid, transaction)
      }
    }
  } else {
    return {
      microserviceIofogUuid: microservice.iofogUuid,
      updatedMicroserviceIofogUuid: updatedMicroservice.iofogUuid
    }
  }
}

async function updateMicroserviceConfigEndPoint (microserviceUuid, config, isCLI, transaction) {
  const query = isCLI
    ? {
        uuid: microserviceUuid
      }
    : {
        uuid: microserviceUuid
      }
  const microservice = await MicroserviceManager.findOneWithCategory(query, transaction)
  if (!microservice) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_MICROSERVICE_UUID, microserviceUuid))
  }
  if (microservice.catalogItem && microservice.catalogItem.category === 'SYSTEM') {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.SYSTEM_MICROSERVICE_UPDATE, microserviceUuid))
  }
  const microserviceConfig = _validateMicroserviceConfig(JSON.stringify(config))
  await MicroserviceManager.update(query, { config: microserviceConfig }, transaction)
  const iofogUuid = microservice.iofogUuid
  await ChangeTrackingService.update(iofogUuid, ChangeTrackingService.events.microserviceConfig, transaction)
  return {
    uuid: microserviceUuid
  }
}

async function updateMicroserviceCatalogEndPoint (microserviceUuid, catalogData, isCLI, transaction) {
  await Validator.validate(catalogData, Validator.schemas.microserviceCatalogPatch)

  const query = { uuid: microserviceUuid }
  const microservice = await MicroserviceManager.findOneWithCategory(query, transaction)
  if (!microservice) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_MICROSERVICE_UUID, microserviceUuid))
  }
  if (microservice.catalogItem && microservice.catalogItem.category === 'SYSTEM') {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.SYSTEM_MICROSERVICE_UPDATE, microserviceUuid))
  }
  if (microservice.isController) {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.SYSTEM_MICROSERVICE_UPDATE, microserviceUuid))
  }
  if (!isCLI) {
    await _validateMicroserviceOnGet(microserviceUuid, transaction)
  }

  const catalog = CatalogContainer.normalizeCatalog(catalogData)
  const volumeMappings = await VolumeMappingManager.findAll({ microserviceUuid }, transaction)
  const tmpfs = await _loadTmpfs(microserviceUuid, transaction)
  const knowledgeCatalog = await _loadKnowledgeCatalog(microserviceUuid, transaction)
  CatalogContainer.validateCatalog(catalog, {
    volumeMappings,
    tmpfs,
    otherCatalog: knowledgeCatalog,
    kind: 'model'
  })
  await _assertCatalogModelsExist(catalog, transaction)
  await _autoAttachCatalogModels(microservice.iofogUuid, catalog, transaction)

  const previousCatalog = await _loadCatalog(microserviceUuid, transaction)
  const rebuild = CatalogContainer.catalogRequiresRebuild(previousCatalog, catalog)
  await _replaceCatalog(catalog, microserviceUuid, transaction)
  await MicroserviceManager.update(query, {
    rebuild: rebuild || !!microservice.rebuild
  }, transaction)

  if (microservice.iofogUuid) {
    const event = rebuild
      ? ChangeTrackingService.events.microserviceList
      : ChangeTrackingService.events.microserviceModels
    await ChangeTrackingService.update(microservice.iofogUuid, event, transaction)
  }

  return {
    uuid: microserviceUuid
  }
}

async function updateMicroserviceKnowledgeEndPoint (microserviceUuid, catalogData, isCLI, transaction) {
  await Validator.validate(catalogData, Validator.schemas.microserviceCatalogPatch)

  const query = { uuid: microserviceUuid }
  const microservice = await MicroserviceManager.findOneWithCategory(query, transaction)
  if (!microservice) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_MICROSERVICE_UUID, microserviceUuid))
  }
  if (microservice.catalogItem && microservice.catalogItem.category === 'SYSTEM') {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.SYSTEM_MICROSERVICE_UPDATE, microserviceUuid))
  }
  if (microservice.isController) {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.SYSTEM_MICROSERVICE_UPDATE, microserviceUuid))
  }
  if (!isCLI) {
    await _validateMicroserviceOnGet(microserviceUuid, transaction)
  }

  const catalog = CatalogContainer.normalizeCatalog(catalogData)
  const volumeMappings = await VolumeMappingManager.findAll({ microserviceUuid }, transaction)
  const tmpfs = await _loadTmpfs(microserviceUuid, transaction)
  const modelsCatalog = await _loadCatalog(microserviceUuid, transaction)
  CatalogContainer.validateCatalog(catalog, {
    volumeMappings,
    tmpfs,
    otherCatalog: modelsCatalog,
    kind: 'knowledge'
  })
  await _assertCatalogKnowledgeExist(catalog, transaction)
  await _autoAttachCatalogKnowledge(microservice.iofogUuid, catalog, transaction)

  const previousCatalog = await _loadKnowledgeCatalog(microserviceUuid, transaction)
  const rebuild = CatalogContainer.catalogRequiresRebuild(previousCatalog, catalog)
  await _replaceKnowledgeCatalog(catalog, microserviceUuid, transaction)
  await MicroserviceManager.update(query, {
    rebuild: rebuild || !!microservice.rebuild
  }, transaction)

  await _flagMicroserviceKnowledge(microservice.iofogUuid, transaction)

  return {
    uuid: microserviceUuid
  }
}

async function getMicroserviceConfigEndPoint (microserviceUuid, isCLI, transaction) {
  const query = isCLI
    ? {
        uuid: microserviceUuid
      }
    : {
        uuid: microserviceUuid
      }
  const microservice = await MicroserviceManager.findOneWithCategory(query, transaction)
  if (!microservice) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_MICROSERVICE_UUID, microserviceUuid))
  }

  if (microservice.catalogItem && microservice.catalogItem.category === 'SYSTEM') {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.SYSTEM_MICROSERVICE_UPDATE, microserviceUuid))
  }
  const microserviceConfig = JSON.parse(microservice.config)
  return {
    config: microserviceConfig
  }
}

async function deleteMicroserviceConfigEndPoint (microserviceUuid, isCLI, transaction) {
  const query = isCLI
    ? {
        uuid: microserviceUuid
      }
    : {
        uuid: microserviceUuid
      }
  const microservice = await MicroserviceManager.findOneWithCategory(query, transaction)
  if (!microservice) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_MICROSERVICE_UUID, microserviceUuid))
  }
  if (microservice.catalogItem && microservice.catalogItem.category === 'SYSTEM') {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.SYSTEM_MICROSERVICE_UPDATE, microserviceUuid))
  }
  const microserviceConfig = {}
  await MicroserviceManager.update(query, { config: JSON.stringify(microserviceConfig) }, transaction)
  const iofogUuid = microservice.iofogUuid
  await ChangeTrackingService.update(iofogUuid, ChangeTrackingService.events.microserviceConfig, transaction)
  return {
    uuid: microserviceUuid
  }
}

async function getSystemMicroserviceConfigEndPoint (microserviceUuid, isCLI, transaction) {
  const query = isCLI
    ? {
        uuid: microserviceUuid
      }
    : {
        uuid: microserviceUuid
      }
  const microservice = await MicroserviceManager.findOneWithCategory(query, transaction)
  if (!microservice) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_MICROSERVICE_UUID, microserviceUuid))
  }
  if (!microservice.catalogItem || microservice.catalogItem.category !== 'SYSTEM') {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.SYSTEM_MICROSERVICE_UPDATE, microserviceUuid))
  }
  const microserviceConfig = JSON.parse(microservice.config)
  return {
    config: microserviceConfig
  }
}

async function updateSystemMicroserviceConfigEndPoint (microserviceUuid, config, isCLI, transaction) {
  const query = isCLI
    ? {
        uuid: microserviceUuid
      }
    : {
        uuid: microserviceUuid
      }
  const microservice = await MicroserviceManager.findOneWithCategory(query, transaction)
  if (!microservice) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_MICROSERVICE_UUID, microserviceUuid))
  }
  if (!microservice.catalogItem || microservice.catalogItem.category !== 'SYSTEM') {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.SYSTEM_MICROSERVICE_UPDATE, microserviceUuid))
  }
  const microserviceConfig = _validateMicroserviceConfig(JSON.stringify(config))
  await MicroserviceManager.update(query, { config: microserviceConfig }, transaction)
  const iofogUuid = microservice.iofogUuid
  await ChangeTrackingService.update(iofogUuid, ChangeTrackingService.events.microserviceConfig, transaction)
  return {
    uuid: microserviceUuid
  }
}

async function deleteSystemMicroserviceConfigEndPoint (microserviceUuid, isCLI, transaction) {
  const query = isCLI
    ? {
        uuid: microserviceUuid
      }
    : {
        uuid: microserviceUuid
      }
  const microservice = await MicroserviceManager.findOneWithCategory(query, transaction)
  if (!microservice) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_MICROSERVICE_UUID, microserviceUuid))
  }
  if (!microservice.catalogItem || microservice.catalogItem.category !== 'SYSTEM') {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.SYSTEM_MICROSERVICE_UPDATE, microserviceUuid))
  }
  const microserviceConfig = {}
  await MicroserviceManager.update(query, { config: JSON.stringify(microserviceConfig) }, transaction)
  const iofogUuid = microservice.iofogUuid
  await ChangeTrackingService.update(iofogUuid, ChangeTrackingService.events.microserviceConfig, transaction)
  return {
    uuid: microserviceUuid
  }
}

async function rebuildMicroserviceEndPoint (microserviceUuid, isCLI, transaction) {
  const query = isCLI
    ? {
        uuid: microserviceUuid
      }
    : {
        uuid: microserviceUuid
      }

  const check = await MicroserviceManager.findOneWithCategory(query, transaction)
  if (check.catalogItem && check.catalogItem.category === 'SYSTEM') {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.SYSTEM_MICROSERVICE_UPDATE, microserviceUuid))
  }

  const microservice = await MicroserviceManager.updateAndFind(query, { rebuild: true }, transaction)

  if (!microservice) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_MICROSERVICE_UUID, microserviceUuid))
  }
  const iofogUuid = microservice.iofogUuid
  await ChangeTrackingService.update(iofogUuid, ChangeTrackingService.events.microserviceCommon, transaction)
  return {
    uuid: microserviceUuid,
    rebuild: true
  }
}

async function rebuildSystemMicroserviceEndPoint (microserviceUuid, isCLI, transaction) {
  const query = isCLI
    ? {
        uuid: microserviceUuid
      }
    : {
        uuid: microserviceUuid
      }

  const microservice = await MicroserviceManager.updateAndFind(query, { rebuild: true }, transaction)

  if (!microservice) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_MICROSERVICE_UUID, microserviceUuid))
  }
  const iofogUuid = microservice.iofogUuid
  await ChangeTrackingService.update(iofogUuid, ChangeTrackingService.events.microserviceCommon, transaction)
  return {
    uuid: microserviceUuid,
    rebuild: true
  }
}

/**
 * checks if microservice image is updated
 * @param {*} microserviceDataUpdateImages
 * @param {*} catalogImages
 */
const _checkIfMicroserviceImagesAreEqual = (microserviceDataUpdateImages, catalogImages) => {
  return imagesAreEqual(microserviceDataUpdateImages, catalogImages)
}

async function deleteMicroserviceEndPoint (microserviceUuid, microserviceData, isCLI, transaction) {
  const where = isCLI
    ? {
        uuid: microserviceUuid
      }
    : {
        uuid: microserviceUuid
      }

  const microservice = await MicroserviceManager.findOneWithStatusAndCategory(where, transaction)
  if (!microservice) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_MICROSERVICE_UUID, microserviceUuid))
  }
  if (!isCLI && microservice.catalogItem && microservice.catalogItem.category === 'SYSTEM') {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.SYSTEM_MICROSERVICE_DELETE, microserviceUuid))
  }
  if (!isCLI && microservice.isController) {
    throw new Errors.ForbiddenError(AppHelper.formatMessage(ErrorMessages.CONTROLLER_MICROSERVICE_DELETE, microserviceUuid))
  }

  const existingService = await ServiceManager.findOne({ type: 'microservice', resource: microservice.uuid }, transaction)
  if (existingService) {
    logger.info(`Deleting service ${existingService.name}`)
    await ServiceServices.deleteServiceEndpoint(existingService.name, transaction)
  }

  // Delete service account for microservice
  await _deleteServiceAccountForMicroservice(microservice.uuid, transaction)

  await deleteMicroserviceWithRoutesAndPortMappings(microservice, transaction)
  await _updateChangeTracking(false, microservice.iofogUuid, transaction)
}

async function deleteNotRunningMicroservices (fog, transaction) {
  const microservices = await MicroserviceManager.findAllWithStatuses({ iofogUuid: fog.uuid }, transaction)
  const toDelete = (microservices || []).filter((microservice) => {
    if (!microservice.delete) {
      return false
    }
    const status = microservice.microserviceStatus && microservice.microserviceStatus.status
    if (!status) {
      return false
    }
    return status === microserviceState.UNKNOWN ||
      status === microserviceState.STOPPING ||
      status === microserviceState.DELETING ||
      status === microserviceState.MARKED_FOR_DELETION
  })
  for (const microservice of toDelete) {
    await module.exports.deleteMicroserviceWithRoutesAndPortMappings(microservice, transaction)
  }
}

async function createPortMappingEndPoint (microserviceUuid, portMappingData, isCLI, transaction) {
  await Validator.validate(portMappingData, Validator.schemas.portsCreate)
  await _validateMicroserviceOnGet(microserviceUuid, transaction)
  const where = isCLI
    ? { uuid: microserviceUuid }
    : { uuid: microserviceUuid }

  const microservice = await MicroserviceManager.findOne(where, transaction)
  if (!microservice) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_MICROSERVICE_UUID, microserviceUuid))
  }

  const agent = await FogManager.findOne({ uuid: microservice.iofogUuid }, transaction)
  if (!agent) {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.INVALID_IOFOG_UUID, microservice.iofogUuid))
  }
  await MicroservicePortService.validatePortMapping(agent, portMappingData, transaction)

  return MicroservicePortService.createPortMapping(microservice, portMappingData, transaction)
}

async function createSystemPortMappingEndPoint (microserviceUuid, portMappingData, isCLI, transaction) {
  await Validator.validate(portMappingData, Validator.schemas.portsCreate)

  const where = isCLI
    ? { uuid: microserviceUuid }
    : { uuid: microserviceUuid }

  const microservice = await MicroserviceManager.findOne(where, transaction)
  if (!microservice) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_MICROSERVICE_UUID, microserviceUuid))
  }

  const agent = await FogManager.findOne({ uuid: microservice.iofogUuid }, transaction)
  if (!agent) {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.INVALID_IOFOG_UUID, microservice.iofogUuid))
  }
  await MicroservicePortService.validatePortMapping(agent, portMappingData, transaction)

  return MicroservicePortService.createPortMapping(microservice, portMappingData, transaction)
}

async function _createExtraHost (microservice, extraHostData, transaction) {
  const msExtraHostData = {
    ...extraHostData,
    microserviceUuid: microservice.uuid
  }

  await MicroserviceExtraHostManager.create(msExtraHostData, transaction)
}

async function _createEnv (microservice, envData, transaction) {
  if (!microservice.iofogUuid) {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.REQUIRED_FOG_NODE))
  }

  const msEnvData = {
    key: envData.key,
    value: envData.value,
    microserviceUuid: microservice.uuid
  }

  // Handle valueFromSecret
  if (envData.valueFromSecret) {
    const [secretName, dataKey] = envData.valueFromSecret.split('/')
    if (!secretName || !dataKey) {
      throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.INVALID_SECRET_REFERENCE, envData.valueFromSecret))
    }
    const secret = await SecretManager.getSecret(secretName, transaction)
    if (!secret) {
      throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.SECRET_NOT_FOUND, secretName))
    }
    if (!secret.data[dataKey]) {
      throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.SECRET_KEY_NOT_FOUND, dataKey, secretName))
    }
    // If it's a TLS secret, decode the base64 value
    if (secret.type === 'tls') {
      try {
        msEnvData.value = Buffer.from(secret.data[dataKey], 'base64').toString('utf-8')
      } catch (error) {
        throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.INVALID_BASE64_VALUE, dataKey, secretName))
      }
    } else {
      msEnvData.value = secret.data[dataKey]
    }
    msEnvData.valueFromSecret = envData.valueFromSecret
  }

  // Handle valueFromConfigMap
  if (envData.valueFromConfigMap) {
    const [configMapName, dataKey] = envData.valueFromConfigMap.split('/')
    if (!configMapName || !dataKey) {
      throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.INVALID_CONFIGMAP_REFERENCE, envData.valueFromConfigMap))
    }
    const configMap = await ConfigMapManager.getConfigMap(configMapName, transaction)
    if (!configMap) {
      throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.CONFIGMAP_NOT_FOUND, configMapName))
    }
    if (!configMap.data[dataKey]) {
      throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.CONFIGMAP_KEY_NOT_FOUND, dataKey, configMapName))
    }
    msEnvData.value = configMap.data[dataKey]
    msEnvData.valueFromConfigMap = envData.valueFromConfigMap
  }

  await MicroserviceEnvManager.create(msEnvData, transaction)
  await MicroservicePortService.switchOnUpdateFlagsForMicroservicesForPortMapping(microservice, transaction)
}

async function _createArg (microservice, arg, transaction) {
  if (!microservice.iofogUuid) {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.REQUIRED_FOG_NODE))
  }

  const msArgData = {
    cmd: arg,
    microserviceUuid: microservice.uuid
  }

  await MicroserviceArgManager.create(msArgData, transaction)
  await MicroservicePortService.switchOnUpdateFlagsForMicroservicesForPortMapping(microservice, transaction)
}

async function _createCdiDevices (microservice, cdiDevices, transaction) {
  if (!microservice.iofogUuid) {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.REQUIRED_FOG_NODE))
  }

  const msCdiDevicesData = {
    cdiDevices,
    microserviceUuid: microservice.uuid
  }

  await MicroserviceCdiDevManager.create(msCdiDevicesData, transaction)
  await MicroservicePortService.switchOnUpdateFlagsForMicroservicesForPortMapping(microservice, transaction)
}

async function _createCapAdd (microservice, capAdd, transaction) {
  if (!microservice.iofogUuid) {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.REQUIRED_FOG_NODE))
  }

  const msCapAddData = {
    capAdd,
    microserviceUuid: microservice.uuid
  }

  await MicroserviceCapAddManager.create(msCapAddData, transaction)
  await MicroservicePortService.switchOnUpdateFlagsForMicroservicesForPortMapping(microservice, transaction)
}

async function _createCapDrop (microservice, capDrop, transaction) {
  if (!microservice.iofogUuid) {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.REQUIRED_FOG_NODE))
  }

  const msCapDropData = {
    capDrop,
    microserviceUuid: microservice.uuid
  }

  await MicroserviceCapDropManager.create(msCapDropData, transaction)
  await MicroservicePortService.switchOnUpdateFlagsForMicroservicesForPortMapping(microservice, transaction)
}

async function deletePortMappingEndPoint (microserviceUuid, internalPort, isCLI, transaction) {
  return MicroservicePortService.deletePortMapping(microserviceUuid, internalPort, isCLI, transaction)
}

async function deleteSystemPortMappingEndPoint (microserviceUuid, internalPort, isCLI, transaction) {
  return MicroservicePortService.deleteSystemPortMapping(microserviceUuid, internalPort, isCLI, transaction)
}

async function listPortMappingsEndPoint (microserviceUuid, isCLI, transaction) {
  return MicroservicePortService.listPortMappings(microserviceUuid, isCLI, transaction)
}

async function isMicroserviceRouter (microservice, transaction) {
  if (microservice.name !== 'router') {
    return false
  }
  const app = await ApplicationManager.findOne({ id: microservice.applicationId }, transaction)
  return !!(app && app.isSystem === true)
}

async function isMicroserviceNats (microservice, transaction) {
  if (microservice.name !== 'nats') {
    return false
  }
  const app = await ApplicationManager.findOne({ id: microservice.applicationId }, transaction)
  return !!(app && app.isSystem === true)
}

async function _applyVolumeMappingChangeTracking (microservice, transaction) {
  await MicroserviceManager.update({ uuid: microservice.uuid }, { rebuild: true }, transaction)
  if (microservice.iofogUuid) {
    await _updateChangeTracking(true, microservice.iofogUuid, transaction)
  }
}

async function createVolumeMappingEndPoint (microserviceUuid, volumeMappingData, isCLI, transaction) {
  await Validator.validate(volumeMappingData, Validator.schemas.volumeMappings)

  const where = isCLI
    ? { uuid: microserviceUuid }
    : { uuid: microserviceUuid }

  const microservice = await MicroserviceManager.findMicroserviceOnGet(where, transaction)
  if (!microservice) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_MICROSERVICE_UUID, microserviceUuid))
  }

  const type = volumeMappingData.type || VOLUME_MAPPING_DEFAULT

  if (_isServiceAccountVolumeType(type)) {
    throw new Errors.ValidationError(
      'Volume mappings of type serviceAccount are system-managed and cannot be created by users'
    )
  }

  const volumeMapping = await VolumeMappingManager.findOne({
    microserviceUuid,
    hostDestination: volumeMappingData.hostDestination,
    containerDestination: volumeMappingData.containerDestination,
    type
  }, transaction)
  if (volumeMapping) {
    throw new Errors.ValidationError(ErrorMessages.VOLUME_MAPPING_ALREADY_EXISTS)
  }

  _validateVolumeMappings([volumeMappingData], {
    rejectShared: await _rejectsSharedVolumeScope(microservice, transaction)
  })

  // Validate volume mount references before creating mapping
  // When type is 'volumeMount', validates that the volume mount exists and is linked to the fog node
  if (volumeMappingData.hostDestination && microservice.iofogUuid) {
    await _validateVolumeMountReference(volumeMappingData.hostDestination, type, microservice.iofogUuid, transaction)
  }

  const volumeMappingObj = {
    microserviceUuid,
    hostDestination: volumeMappingData.hostDestination,
    containerDestination: volumeMappingData.containerDestination,
    accessMode: volumeMappingData.accessMode,
    type: volumeMappingData.type || type,
    scope: volumeMappingData.scope || PRIVATE_SCOPE
  }

  const created = await VolumeMappingManager.create(volumeMappingObj, transaction)
  await _applyVolumeMappingChangeTracking(microservice, transaction)
  return created
}

async function createSystemVolumeMappingEndPoint (microserviceUuid, volumeMappingData, isCLI, transaction) {
  await Validator.validate(volumeMappingData, Validator.schemas.volumeMappings)

  const where = isCLI
    ? { uuid: microserviceUuid }
    : { uuid: microserviceUuid }

  const microservice = await MicroserviceManager.findOne(where, transaction)
  if (!microservice) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_MICROSERVICE_UUID, microserviceUuid))
  }

  const type = volumeMappingData.type || VOLUME_MAPPING_DEFAULT

  if (_isServiceAccountVolumeType(type)) {
    throw new Errors.ValidationError(
      'Volume mappings of type serviceAccount are system-managed and cannot be created by users'
    )
  }

  const volumeMapping = await VolumeMappingManager.findOne({
    microserviceUuid,
    hostDestination: volumeMappingData.hostDestination,
    containerDestination: volumeMappingData.containerDestination,
    type
  }, transaction)
  if (volumeMapping) {
    throw new Errors.ValidationError(ErrorMessages.VOLUME_MAPPING_ALREADY_EXISTS)
  }

  _validateVolumeMappings([volumeMappingData], {
    rejectShared: await _rejectsSharedVolumeScope(microservice, transaction)
  })

  // Validate volume mount references before creating mapping
  // When type is 'volumeMount', validates that the volume mount exists and is linked to the fog node
  if (volumeMappingData.hostDestination && microservice.iofogUuid) {
    await _validateVolumeMountReference(volumeMappingData.hostDestination, type, microservice.iofogUuid, transaction)
  }

  const volumeMappingObj = {
    microserviceUuid,
    hostDestination: volumeMappingData.hostDestination,
    containerDestination: volumeMappingData.containerDestination,
    accessMode: volumeMappingData.accessMode,
    type: volumeMappingData.type || type,
    scope: volumeMappingData.scope || PRIVATE_SCOPE
  }

  const created = await VolumeMappingManager.create(volumeMappingObj, transaction)
  await _applyVolumeMappingChangeTracking(microservice, transaction)
  return created
}

async function deleteVolumeMappingEndPoint (microserviceUuid, volumeMappingUuid, isCLI, transaction) {
  const where = isCLI
    ? { uuid: microserviceUuid }
    : { uuid: microserviceUuid }

  const microservice = await MicroserviceManager.findOne(where, transaction)
  if (!microservice) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_MICROSERVICE_UUID, microserviceUuid))
  }

  const volumeMappingWhere = {
    uuid: volumeMappingUuid,
    microserviceUuid
  }

  const volumeMapping = await VolumeMappingManager.findOne(volumeMappingWhere, transaction)
  if (!volumeMapping) {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.INVALID_VOLUME_MAPPING_UUID, volumeMappingUuid))
  }

  if (_isServiceAccountVolumeType(volumeMapping.type)) {
    throw new Errors.ValidationError(
      'Volume mappings of type serviceAccount are system-managed and cannot be deleted by users'
    )
  }

  const affectedRows = await VolumeMappingManager.delete(volumeMappingWhere, transaction)
  if (affectedRows === 0) {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.INVALID_VOLUME_MAPPING_UUID, volumeMappingUuid))
  }

  await _applyVolumeMappingChangeTracking(microservice, transaction)
}

async function deleteSystemVolumeMappingEndPoint (microserviceUuid, volumeMappingUuid, isCLI, transaction) {
  const where = isCLI
    ? { uuid: microserviceUuid }
    : { uuid: microserviceUuid }

  const microservice = await MicroserviceManager.findOne(where, transaction)
  if (!microservice) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_MICROSERVICE_UUID, microserviceUuid))
  }

  const volumeMappingWhere = {
    uuid: volumeMappingUuid,
    microserviceUuid
  }

  const volumeMapping = await VolumeMappingManager.findOne(volumeMappingWhere, transaction)
  if (!volumeMapping) {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.INVALID_VOLUME_MAPPING_UUID, volumeMappingUuid))
  }

  if (_isServiceAccountVolumeType(volumeMapping.type)) {
    throw new Errors.ValidationError(
      'Volume mappings of type serviceAccount are system-managed and cannot be deleted by users'
    )
  }

  const affectedRows = await VolumeMappingManager.delete(volumeMappingWhere, transaction)
  if (affectedRows === 0) {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.INVALID_VOLUME_MAPPING_UUID, volumeMappingUuid))
  }

  await _applyVolumeMappingChangeTracking(microservice, transaction)
}

async function listVolumeMappingsEndPoint (microserviceUuid, isCLI, transaction) {
  const where = isCLI
    ? { uuid: microserviceUuid }
    : { uuid: microserviceUuid }
  const microservice = await MicroserviceManager.findOne(where, transaction)
  if (!microservice) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_MICROSERVICE_UUID, microserviceUuid))
  }

  const volumeMappingWhere = {
    microserviceUuid
  }
  return VolumeMappingManager.findAll(volumeMappingWhere, transaction)
}

// this function works with escape and unescape config, in case of unescaped config, the first split will not work,
// but the second will work
function _validateMicroserviceConfig (config) {
  let result
  if (config) {
    result = config.split('\\"').join('"').split('"').join('\"') // eslint-disable-line no-useless-escape
  }
  return result
}

function _validateMicroserviceAnnotations (annotations) {
  let result
  if (annotations) {
    result = annotations.split('\\"').join('"').split('"').join('\"') // eslint-disable-line no-useless-escape
  }
  return result
}

function _validateMicroserviceSchedule (schedule, isSystem) {
  if (schedule === undefined || schedule === null) {
    return
  }
  if (!Number.isInteger(schedule)) {
    throw new Errors.ValidationError('Microservice schedule must be an integer')
  }
  if (isSystem) {
    if (schedule < 0 || schedule > 5) {
      throw new Errors.ValidationError('System microservice schedule must be between 0 and 5')
    }
    return
  }
  if (schedule < 6 || schedule > 100) {
    throw new Errors.ValidationError('Microservice schedule must be between 6 and 100')
  }
}

function _validateMicroserviceHealthCheck (healthCheck) {
  let result
  if (healthCheck) {
    // Convert the health check object to a JSON string for database storage
    result = JSON.stringify(healthCheck)
  }
  return result
}

function _processHealthCheckForDB (healthCheckData) {
  if (!healthCheckData) return null

  return {
    test: _validateMicroserviceHealthCheck(healthCheckData.test),
    interval: healthCheckData.interval,
    timeout: healthCheckData.timeout,
    startPeriod: healthCheckData.startPeriod,
    startInterval: healthCheckData.startInterval,
    retries: healthCheckData.retries
  }
}

async function _createMicroservice (microserviceData, isCLI, transaction) {
  const config = _validateMicroserviceConfig(microserviceData.config)
  const annotations = _validateMicroserviceAnnotations(microserviceData.annotations)

  let newMicroservice = {
    uuid: AppHelper.generateUUID(),
    name: microserviceData.name,
    config,
    annotations,
    catalogItemId: microserviceData.catalogItemId,
    iofogUuid: microserviceData.iofogUuid,
    hostNetworkMode: microserviceData.hostNetworkMode,
    isPrivileged: microserviceData.isPrivileged,
    cpuSetCpus: microserviceData.cpuSetCpus,
    memoryLimit: microserviceData.memoryLimit,
    pidMode: microserviceData.pidMode,
    ipcMode: microserviceData.ipcMode,
    cdiDevices: microserviceData.cdiDevices,
    capAdd: microserviceData.capAdd,
    capDrop: microserviceData.capDrop,
    runAsUser: microserviceData.runAsUser,
    platform: microserviceData.platform,
    runtime: microserviceData.runtime,
    registryId: microserviceData.registryId || 1,
    schedule: microserviceData.schedule || 50,
    logSize: (microserviceData.logSize || constants.MICROSERVICE_DEFAULT_LOG_SIZE) * 1,
    natsAccess: !!microserviceData.natsAccess,
    natsRuleId: microserviceData.natsRuleId
  }

  _assignContainerColumns(newMicroservice, microserviceData)

  newMicroservice = AppHelper.deleteUndefinedFields(newMicroservice)

  if (newMicroservice.registryId) {
    const registry = await RegistryManager.findOne({ id: newMicroservice.registryId }, transaction)
    if (!registry) {
      throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_REGISTRY_ID, newMicroservice.registryId))
    }
  }

  // validate application
  const application = await _validateApplication(microserviceData.application, isCLI, transaction)
  newMicroservice.applicationId = application.id
  if (newMicroservice.natsAccess && !application.natsAccess) {
    throw new Errors.ValidationError('Microservice natsAccess requires application natsAccess=true')
  }

  await _checkForDuplicateName(newMicroservice.name, {}, newMicroservice.applicationId, transaction)

  // validate fog node
  if (newMicroservice.iofogUuid) {
    const fog = await FogManager.findOne({ uuid: newMicroservice.iofogUuid }, transaction)
    if (!fog || fog.length === 0) {
      throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_IOFOG_UUID, newMicroservice.iofogUuid))
    }
  }

  return MicroserviceManager.create(newMicroservice, transaction)
}

async function _validateApplication (name, isCLI, transaction) {
  if (!name) {
    return null
  }

  // Force name conversion to string for PG
  const where = isCLI
    ? { name: name.toString(), isSystem: false }
    : { name: name.toString(), isSystem: false }

  const application = await ApplicationManager.findOne(where, transaction)
  if (!application) {
    // Try with id - but only if name is actually a valid integer
    if (Number.isInteger(Number(name)) && !isNaN(name)) {
      const where = isCLI
        ? { id: parseInt(name), isSystem: false }
        : { id: parseInt(name), isSystem: false }

      const application = await ApplicationManager.findOne(where, transaction)
      if (!application) {
        throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_APPLICATION_ID, name))
      }
      return application
    } else {
      // If name is not a valid integer, it's not a valid ID either
      throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_APPLICATION_ID, name))
    }
  }
  return application
}

async function _validateSystemApplication (name, isCLI, transaction) {
  if (!name) {
    return null
  }

  // Force name conversion to string for PG
  const where = isCLI
    ? { name: name.toString(), isSystem: true }
    : { name: name.toString(), isSystem: true }

  const application = await ApplicationManager.findOne(where, transaction)
  if (!application) {
    // Try with id - but only if name is actually a valid integer
    if (Number.isInteger(Number(name)) && !isNaN(name)) {
      const where = isCLI
        ? { id: parseInt(name), isSystem: true }
        : { id: parseInt(name), isSystem: true }

      const application = await ApplicationManager.findOne(where, transaction)
      if (!application) {
        throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_APPLICATION_ID, name))
      }
      return application
    } else {
      // If name is not a valid integer, it's not a valid ID either
      throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_APPLICATION_ID, name))
    }
  }
  return application
}

async function _createMicroserviceStatus (microservice, transaction) {
  return MicroserviceStatusManager.create({
    microserviceUuid: microservice.uuid
  }, transaction)
}

async function _createMicroserviceExecStatus (microservice, transaction) {
  return MicroserviceExecStatusManager.create({
    microserviceUuid: microservice.uuid
  }, transaction)
}

async function _createMicroserviceImages (microservice, images, transaction) {
  const newImages = []
  for (const img of images) {
    const newImg = Object.assign({}, img)
    newImg.microserviceUuid = microservice.uuid
    newImages.push(newImg)
  }
  return CatalogItemImageManager.bulkCreate(newImages, transaction)
}

async function _createVolumeMappings (microservice, volumeMappings, transaction) {
  // Validate volume mount references before creating mappings
  // When type is 'volumeMount', validates that the volume mount exists and is linked to the fog node
  if (volumeMappings && microservice.iofogUuid) {
    for (const volumeMapping of volumeMappings) {
      if (volumeMapping.hostDestination) {
        const type = volumeMapping.type || VOLUME_MAPPING_DEFAULT
        await _validateVolumeMountReference(volumeMapping.hostDestination, type, microservice.iofogUuid, transaction)
      }
    }
  }

  const mappings = []
  for (const volumeMapping of volumeMappings) {
    mappings.push({
      microserviceUuid: microservice.uuid,
      hostDestination: volumeMapping.hostDestination,
      containerDestination: volumeMapping.containerDestination,
      accessMode: volumeMapping.accessMode,
      type: volumeMapping.type || VOLUME_MAPPING_DEFAULT,
      scope: volumeMapping.scope || PRIVATE_SCOPE
    })
  }

  await VolumeMappingManager.bulkCreate(mappings, transaction)
}

/** Checks the mappings and links their volume mounts to the agent. Writes them only when they changed. */
async function _updateVolumeMappings (volumeMappings, microserviceUuid, changed, transaction) {
  // Get microservice to find fogUuid for volume mount validation
  const microservice = await MicroserviceManager.findOne({ uuid: microserviceUuid }, transaction)
  if (!microservice) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_MICROSERVICE_UUID, microserviceUuid))
  }

  _validateVolumeMappings(volumeMappings, {
    rejectShared: await _rejectsSharedVolumeScope(microservice, transaction)
  })

  // Validate volume mount references before updating mappings
  // When type is 'volumeMount', validates that the volume mount exists and is linked to the fog node
  if (volumeMappings && microservice.iofogUuid) {
    for (const volumeMapping of volumeMappings) {
      if (volumeMapping.hostDestination) {
        const type = volumeMapping.type || VOLUME_MAPPING_DEFAULT
        await _validateVolumeMountReference(volumeMapping.hostDestination, type, microservice.iofogUuid, transaction)
      }
    }
  }

  if (!changed) {
    await _injectServiceAccountVolume(microservice, transaction)
    return
  }

  await VolumeMappingManager.delete({
    microserviceUuid
  }, transaction)

  for (const volumeMapping of volumeMappings) {
    const type = volumeMapping.type || VOLUME_MAPPING_DEFAULT
    const volumeMappingObj = {
      microserviceUuid,
      hostDestination: volumeMapping.hostDestination,
      containerDestination: volumeMapping.containerDestination,
      accessMode: volumeMapping.accessMode,
      type,
      scope: volumeMapping.scope || PRIVATE_SCOPE
    }

    await VolumeMappingManager.create(volumeMappingObj, transaction)
  }

  await _injectServiceAccountVolume(microservice, transaction)
}

async function _updateImages (images, microserviceUuid, transaction) {
  await CatalogItemImageManager.delete({
    microserviceUuid
  }, transaction)
  return _createMicroserviceImages({ uuid: microserviceUuid }, images, transaction)
}

async function _deleteImages (microserviceUuid, transaction) {
  await CatalogItemImageManager.delete({
    microserviceUuid
  }, transaction)
}

async function _updateExtraHosts (extraHosts, microserviceUuid, transaction) {
  await MicroserviceExtraHostManager.delete({
    microserviceUuid
  }, transaction)
  for (const extraHost of extraHosts) {
    await _createExtraHost({ uuid: microserviceUuid }, extraHost, transaction)
  }
}

async function _buildEnvRecords (env, microserviceUuid, transaction) {
  const records = []
  for (const envData of env) {
    records.push(await WorkloadSpec.buildEnvRecord(microserviceUuid, envData, transaction))
  }
  return records
}

async function _updateEnv (envRecords, microserviceUuid, transaction) {
  await MicroserviceEnvManager.delete({
    microserviceUuid
  }, transaction)
  for (const envRecord of envRecords) {
    await MicroserviceEnvManager.create(envRecord, transaction)
  }
}

async function _updateArg (arg, microserviceUuid, transaction) {
  await MicroserviceArgManager.delete({
    microserviceUuid
  }, transaction)
  for (const argData of arg) {
    const envObj = {
      microserviceUuid,
      cmd: argData
    }

    await MicroserviceArgManager.create(envObj, transaction)
  }
}

async function _updateCdiDevices (cdiDevices, microserviceUuid, transaction) {
  await MicroserviceCdiDevManager.delete({
    microserviceUuid
  }, transaction)
  for (const cdiDevicesData of cdiDevices) {
    const envObj = {
      microserviceUuid,
      cdiDevices: cdiDevicesData
    }

    await MicroserviceCdiDevManager.create(envObj, transaction)
  }
}

async function _updateCapAdd (capAdd, microserviceUuid, transaction) {
  await MicroserviceCapAddManager.delete({
    microserviceUuid
  }, transaction)
  for (const capAddData of capAdd) {
    const envObj = {
      microserviceUuid,
      capAdd: capAddData
    }

    await MicroserviceCapAddManager.create(envObj, transaction)
  }
}

async function _updateCapDrop (capDrop, microserviceUuid, transaction) {
  await MicroserviceCapDropManager.delete({
    microserviceUuid
  }, transaction)
  for (const capDropData of capDrop) {
    const envObj = {
      microserviceUuid,
      capDrop: capDropData
    }

    await MicroserviceCapDropManager.create(envObj, transaction)
  }
}

async function _updatePorts (newPortMappings, microservice, transaction) {
  await MicroservicePortService.deletePortMappings(microservice, transaction)
  for (const portMapping of newPortMappings) {
    await createPortMappingEndPoint(microservice.uuid, portMapping, false, transaction)
  }
}

async function _updateSystemPorts (newPortMappings, microservice, transaction) {
  await MicroservicePortService.deletePortMappings(microservice, transaction)
  for (const portMapping of newPortMappings) {
    await createSystemPortMappingEndPoint(microservice.uuid, portMapping, false, transaction)
  }
}

async function _flagMicroserviceKnowledge (fogUuid, transaction) {
  if (!fogUuid) {
    return
  }
  await ChangeTrackingService.update(fogUuid, ChangeTrackingService.events.microserviceKnowledge, transaction)
}

async function _updateChangeTracking (configUpdated, fogNodeUuid, transaction) {
  if (configUpdated) {
    // Spec updates other than a catalog-only PATCH reload the full microservice list.
    await ChangeTrackingService.update(fogNodeUuid, ChangeTrackingService.events.microserviceCommon, transaction)
  } else {
    await ChangeTrackingService.update(fogNodeUuid, ChangeTrackingService.events.microserviceList, transaction)
  }
}

async function _checkForDuplicateName (name, item, applicationId, transaction) {
  if (name) {
    const where = item.id
      ? {
          name,
          uuid: { [Op.ne]: item.id },
          delete: false,
          applicationId
        }
      : {
          name,
          applicationId,
          delete: false
        }

    const result = await MicroserviceManager.findOne(where, transaction)
    if (result) {
      throw new Errors.DuplicatePropertyError(AppHelper.formatMessage(ErrorMessages.DUPLICATE_NAME, name))
    }
  }
}

async function _validateMicroserviceOnGet (microserviceUuid, transaction) {
  const where = {
    uuid: microserviceUuid
  }
  const microservice = await MicroserviceManager.findMicroserviceOnGet(where, transaction)
  if (!microservice) {
    throw new Errors.NotFoundError(ErrorMessages.INVALID_MICROSERVICE_USER)
  }
}

async function _validateSystemMicroserviceOnGet (microserviceUuid, transaction) {
  const where = {
    uuid: microserviceUuid
  }
  const microservice = await MicroserviceManager.findSystemMicroserviceOnGet(where, transaction)
  if (!microservice) {
    throw new Errors.NotFoundError(ErrorMessages.INVALID_MICROSERVICE_USER)
  }
}

async function deleteMicroserviceWithRoutesAndPortMappings (microservice, transaction) {
  // Clear Microservice -> NatsUser FK before revoking user (Postgres/MySQL enforce FK; SQLite does not)
  await MicroserviceManager.update(
    { uuid: microservice.uuid },
    { natsAccountId: null, natsUserId: null, natsCredsSecretName: null },
    transaction
  )
  await NatsAuthService.revokeMicroserviceUser(microservice.uuid, transaction)
  await MicroservicePortService.deletePortMappings(microservice, transaction)

  // Delete service account for microservice (safety net in case it wasn't deleted earlier)
  await _deleteServiceAccountForMicroservice(microservice.uuid, transaction)

  await MicroserviceManager.delete({
    uuid: microservice.uuid
  }, transaction)
}

async function _buildGetMicroserviceResponse (microservice, transaction) {
  const microserviceUuid = microservice.uuid

  // get additional data
  const portMappings = await MicroservicePortService.getPortMappings(microserviceUuid, transaction)
  const application = await ApplicationManager.findOne({ id: microservice.applicationId }, transaction)
  const extraHosts = await MicroserviceExtraHostManager.findAll({ microserviceUuid }, transaction)
  const images = await CatalogItemImageManager.findAll({ microserviceUuid }, transaction)
  const volumeMappings = await VolumeMappingManager.findAll({ microserviceUuid }, transaction)
  const env = await MicroserviceEnvManager.findAllExcludeFields({ microserviceUuid }, transaction)
  const cmdRows = await MicroserviceArgManager.findAll({ microserviceUuid }, transaction)
  const arg = CatalogContainer.tokensFromRows(cmdRows, 'cmd')
  const entrypointRows = await MicroserviceEntrypointManager.findAll({ microserviceUuid }, transaction)
  const entrypoint = CatalogContainer.tokensFromRows(entrypointRows, 'entrypoint')
  const deviceRows = await MicroserviceDeviceManager.findAll({ microserviceUuid }, transaction)
  const devices = CatalogContainer.devicesFromRows(deviceRows)
  const tmpfsRows = await MicroserviceTmpfsManager.findAll({ microserviceUuid }, transaction)
  const tmpfs = CatalogContainer.tmpfsFromRows(tmpfsRows)
  const ulimitRows = await MicroserviceUlimitManager.findAll({ microserviceUuid }, transaction)
  const ulimits = CatalogContainer.ulimitsFromRows(ulimitRows)
  const catalog = await _loadCatalog(microserviceUuid, transaction)
  const knowledge = await _loadKnowledgeCatalog(microserviceUuid, transaction)
  const cdiDevices = await MicroserviceCdiDevManager.findAllExcludeFields({ microserviceUuid }, transaction)
  const cdiDevs = cdiDevices.map((it) => it.cdiDevices)
  const capAdd = await MicroserviceCapAddManager.findAllExcludeFields({ microserviceUuid }, transaction)
  const capAdds = capAdd.map((it) => it.capAdd)
  const capDrop = await MicroserviceCapDropManager.findAllExcludeFields({ microserviceUuid }, transaction)
  const capDrops = capDrop.map((it) => it.capDrop)
  const status = await MicroserviceStatusManager.findAllExcludeFields({ microserviceUuid }, transaction)
  const execStatus = await MicroserviceExecStatusManager.findAllExcludeFields({ microserviceUuid }, transaction)
  const healthCheck = await MicroserviceHealthCheckManager.findAllExcludeFields({ microserviceUuid }, transaction)
  // build microservice response
  const res = Object.assign({}, microservice)
  res.ports = []
  for (const pm of portMappings) {
    const mapping = { internal: pm.portInternal, external: pm.portExternal, protocol: pm.isUdp ? 'udp' : 'tcp' }
    // await MicroservicePortService.buildPublicPortMapping(pm, mapping, transaction)
    res.ports.push(mapping)
  }
  res.volumeMappings = volumeMappings.map((vm) => vm.dataValues)
  res.env = env
  res.cmd = arg
  const hydrated = CatalogContainer.hydrateJsonColumns(res)
  res.sysctls = hydrated.sysctls
  res.supplementalGroups = hydrated.supplementalGroups
  if (entrypoint.length > 0) {
    res.entrypoint = entrypoint
  } else {
    delete res.entrypoint
  }
  if (arg.length > 0) {
    res.commands = arg
  } else {
    delete res.commands
  }
  res.ulimits = Object.keys(ulimits).length > 0 ? ulimits : null
  res.devices = devices
  res.tmpfs = tmpfs
  res.models = catalog
  res.knowledge = knowledge
  res.runAsGroup = res.runAsGroup || ''
  res.cdiDevices = cdiDevs
  res.capAdd = capAdds
  res.capDrop = capDrops
  res.extraHosts = extraHosts.map(eH => ({ name: eH.name, address: eH.template, value: eH.value }))
  res.images = images.map(i => ({ containerImage: i.containerImage, archId: i.archId }))
  if (status && status.length) {
    res.status = projectStatusForApi(status[0])
  }
  if (execStatus && execStatus.length) {
    res.execStatus = execStatus[0]
  }
  if (healthCheck && healthCheck.length) {
    const healthCheckData = healthCheck[0]
    // Create a copy of the health check data to avoid modifying the Sequelize object
    const healthCheckResponse = {
      test: healthCheckData.test
    }

    // Only add fields if they are not null
    if (healthCheckData.interval !== null) {
      healthCheckResponse.interval = healthCheckData.interval
    }
    if (healthCheckData.timeout !== null) {
      healthCheckResponse.timeout = healthCheckData.timeout
    }
    if (healthCheckData.startPeriod !== null) {
      healthCheckResponse.startPeriod = healthCheckData.startPeriod
    }
    if (healthCheckData.startInterval !== null) {
      healthCheckResponse.startInterval = healthCheckData.startInterval
    }
    if (healthCheckData.retries !== null) {
      healthCheckResponse.retries = healthCheckData.retries
    }

    // Handle the test field - ensure it's always an array
    if (healthCheckResponse.test) {
      if (typeof healthCheckResponse.test === 'string') {
        // It's a JSON string, try to parse it
        try {
          healthCheckResponse.test = JSON.parse(healthCheckResponse.test)
        } catch (e) {
          // If not valid JSON, treat as a single string command
          healthCheckResponse.test = [healthCheckResponse.test]
        }
      } else if (!Array.isArray(healthCheckResponse.test)) {
        // If it's not an array, convert to array
        healthCheckResponse.test = [healthCheckResponse.test]
      }
      // If it's already an array, leave as is
    }

    if (healthCheckResponse.test && healthCheckResponse.test.length > 0) {
      res.healthCheck = healthCheckResponse
    } else {
      res.healthCheck = {}
    }
  }

  res.logSize *= 1

  res.application = (application || { name: '' }).name

  // API retrocompatibility
  res.flowId = res.applicationId

  // Resolve natsRuleId to rule name for API response
  let natsRuleName = null
  if (res.natsRuleId) {
    const natsRule = await NatsUserRuleManager.findOne({ id: res.natsRuleId }, transaction)
    natsRuleName = natsRule ? natsRule.name : null
  }
  res.natsConfig = {
    natsAccess: !!res.natsAccess,
    natsRule: natsRuleName
  }
  delete res.natsRuleId

  delete res.serviceAccount
  res.serviceAccount = await _resolveServiceAccountForUserResponse(microservice, transaction)

  return res
}

async function setMicroservicesObservedStopping (microserviceUuids, transaction) {
  const uuids = (microserviceUuids || []).filter(Boolean)
  if (!uuids.length) {
    return
  }
  const observedStatus = applyRuntimeMetrics(
    Object.assign({ status: microserviceState.STOPPING }, zeroRuntimeMetrics()),
    microserviceState.STOPPING
  )
  await MicroserviceStatusManager.update({ microserviceUuid: uuids }, observedStatus, transaction)
  await MicroserviceExecStatusManager.update({
    microserviceUuid: uuids
  }, {
    status: microserviceExecState.INACTIVE,
    execSessionId: ''
  }, transaction)
}

async function startMicroserviceEndPoint (microserviceUuid, isCLI, transaction) {
  const microservice = await MicroserviceManager.findOneWithCategory({ uuid: microserviceUuid }, transaction)
  if (!microservice) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_MICROSERVICE_UUID, microserviceUuid))
  }
  if (microservice.catalogItem && microservice.catalogItem.category === 'SYSTEM') {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.SYSTEM_MICROSERVICE_UPDATE, microserviceUuid))
  }

  // Check if the parent application is activated
  const application = await ApplicationManager.findOne({ id: microservice.applicationId }, transaction)
  if (!application || !application.isActivated) {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.APPLICATION_NOT_ACTIVATED, application ? application.name : 'Unknown'))
  }

  await MicroserviceManager.update({ uuid: microservice.uuid }, { isActivated: true }, transaction)
  await ChangeTrackingService.update(microservice.iofogUuid, ChangeTrackingService.events.microserviceList, transaction)

  return {
    uuid: microservice.uuid,
    isActivated: true
  }
}

async function stopMicroserviceEndPoint (microserviceUuid, isCLI, transaction) {
  const microservice = await MicroserviceManager.findOneWithCategory({ uuid: microserviceUuid }, transaction)
  if (!microservice) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_MICROSERVICE_UUID, microserviceUuid))
  }
  if (microservice.catalogItem && microservice.catalogItem.category === 'SYSTEM') {
    throw new Errors.ValidationError(AppHelper.formatMessage(ErrorMessages.SYSTEM_MICROSERVICE_UPDATE, microserviceUuid))
  }

  await MicroserviceManager.update({ uuid: microservice.uuid }, { isActivated: false }, transaction)
  await setMicroservicesObservedStopping([microservice.uuid], transaction)
  await ChangeTrackingService.update(microservice.iofogUuid, ChangeTrackingService.events.microserviceList, transaction)

  return {
    uuid: microservice.uuid,
    isActivated: false
  }
}

async function reconcileNatsForApplication (applicationId, transaction) {
  const application = await ApplicationManager.findOne({ id: applicationId }, transaction)
  if (!application) {
    return
  }
  const microservices = await MicroserviceManager.findAll({ applicationId }, transaction)
  const reconcileTriggerOptions = { triggerReconcile: false }
  for (const microservice of microservices) {
    if (!application.natsAccess || !microservice.natsAccess) {
      if (microservice.natsUserId || microservice.natsCredsSecretName || microservice.natsAccess) {
        await NatsAuthService.revokeMicroserviceUser(microservice.uuid, transaction, reconcileTriggerOptions)
        await _detachNatsCredsForMicroservice(microservice, transaction)
      }
      continue
    }
    await NatsAuthService.reissueUserForMicroservice(microservice.uuid, transaction, reconcileTriggerOptions)
    const refreshed = await MicroserviceManager.findOne({ uuid: microservice.uuid }, transaction)
    await _ensureNatsCredsForMicroservice(refreshed || microservice, transaction)
  }
}

module.exports = {
  hasMissingNatsCaForFog,
  refreshNatsConnectionSettingsForFog: TransactionDecorator.generateTransaction(refreshNatsConnectionSettingsForFog),
  createMicroserviceEndPoint: TransactionDecorator.generateTransaction(createMicroserviceEndPoint),
  createPortMappingEndPoint: TransactionDecorator.generateTransaction(createPortMappingEndPoint),
  createSystemPortMappingEndPoint: TransactionDecorator.generateTransaction(createSystemPortMappingEndPoint),
  createVolumeMappingEndPoint: TransactionDecorator.generateTransaction(createVolumeMappingEndPoint),
  createSystemVolumeMappingEndPoint: TransactionDecorator.generateTransaction(createSystemVolumeMappingEndPoint),
  deleteMicroserviceEndPoint: TransactionDecorator.generateTransaction(deleteMicroserviceEndPoint),
  deleteMicroserviceWithRoutesAndPortMappings,
  deleteNotRunningMicroservices,
  deletePortMappingEndPoint: TransactionDecorator.generateTransaction(deletePortMappingEndPoint),
  deleteSystemPortMappingEndPoint: TransactionDecorator.generateTransaction(deleteSystemPortMappingEndPoint),
  deleteVolumeMappingEndPoint: TransactionDecorator.generateTransaction(deleteVolumeMappingEndPoint),
  deleteSystemVolumeMappingEndPoint: TransactionDecorator.generateTransaction(deleteSystemVolumeMappingEndPoint),
  getMicroserviceEndPoint: TransactionDecorator.generateTransaction(getMicroserviceEndPoint),
  getSystemMicroserviceEndPoint: TransactionDecorator.generateTransaction(getSystemMicroserviceEndPoint),
  isMicroserviceRouter,
  isMicroserviceNats,
  listMicroservicePortMappingsEndPoint: TransactionDecorator.generateTransaction(listPortMappingsEndPoint),
  listMicroservicesEndPoint: TransactionDecorator.generateTransaction(listMicroservicesEndPoint),
  listSystemMicroservicesEndPoint: TransactionDecorator.generateTransaction(listSystemMicroservicesEndPoint),
  listVolumeMappingsEndPoint: TransactionDecorator.generateTransaction(listVolumeMappingsEndPoint),
  updateMicroserviceEndPoint: TransactionDecorator.generateTransaction(updateMicroserviceEndPoint),
  updateSystemMicroserviceEndPoint: TransactionDecorator.generateTransaction(updateSystemMicroserviceEndPoint),
  updateMicroserviceConfigEndPoint: TransactionDecorator.generateTransaction(updateMicroserviceConfigEndPoint),
  updateMicroserviceCatalogEndPoint: TransactionDecorator.generateTransaction(updateMicroserviceCatalogEndPoint),
  updateMicroserviceKnowledgeEndPoint: TransactionDecorator.generateTransaction(updateMicroserviceKnowledgeEndPoint),
  getMicroserviceConfigEndPoint: TransactionDecorator.generateTransaction(getMicroserviceConfigEndPoint),
  getSystemMicroserviceConfigEndPoint: TransactionDecorator.generateTransaction(getSystemMicroserviceConfigEndPoint),
  deleteMicroserviceConfigEndPoint: TransactionDecorator.generateTransaction(deleteMicroserviceConfigEndPoint),
  updateSystemMicroserviceConfigEndPoint: TransactionDecorator.generateTransaction(updateSystemMicroserviceConfigEndPoint),
  deleteSystemMicroserviceConfigEndPoint: TransactionDecorator.generateTransaction(deleteSystemMicroserviceConfigEndPoint),
  rebuildMicroserviceEndPoint: TransactionDecorator.generateTransaction(rebuildMicroserviceEndPoint),
  rebuildSystemMicroserviceEndPoint: TransactionDecorator.generateTransaction(rebuildSystemMicroserviceEndPoint),
  buildGetMicroserviceResponse: _buildGetMicroserviceResponse,
  updateChangeTracking: _updateChangeTracking,
  startMicroserviceEndPoint: TransactionDecorator.generateTransaction(startMicroserviceEndPoint),
  stopMicroserviceEndPoint: TransactionDecorator.generateTransaction(stopMicroserviceEndPoint),
  setMicroservicesObservedStopping,
  reconcileNatsForApplication: TransactionDecorator.generateTransaction(reconcileNatsForApplication),
  injectServiceAccountVolume: _injectServiceAccountVolume,
  stripUserServiceAccountVolumeMappings: _stripUserServiceAccountVolumeMappings,
  createOrUpdateServiceAccountForMicroservice: _createOrUpdateServiceAccountForMicroservice
}
