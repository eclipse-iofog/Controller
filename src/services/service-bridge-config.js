const FogManager = require('../data/managers/iofog-manager')
const MicroserviceManager = require('../data/managers/microservice-manager')
const RouterManager = require('../data/managers/router-manager')
const ServiceManager = require('../data/managers/service-manager')
const ChangeTrackingService = require('./change-tracking-service')
const IofogService = require('./iofog-service')
const {
  ensureSystemApplication,
  getSystemMicroserviceName
} = require('../helpers/system-naming')
const Errors = require('../helpers/errors')
const ErrorMessages = require('../helpers/error-messages')
const AppHelper = require('../helpers/app-helper')
const Constants = require('../helpers/constants')

function isServiceDerivedBridgeKey (name) {
  return typeof name === 'string' && name.endsWith('-listener')
}

function stripServiceDerivedBridges (config) {
  const result = JSON.parse(JSON.stringify(config || {}))
  if (!result.bridges) {
    result.bridges = { tcpConnectors: {}, tcpListeners: {} }
    return result
  }
  if (result.bridges.tcpListeners) {
    for (const key of Object.keys(result.bridges.tcpListeners)) {
      if (isServiceDerivedBridgeKey(key)) {
        delete result.bridges.tcpListeners[key]
      }
    }
  }
  return result
}

function buildTcpListenerForService (service) {
  return IofogService._buildTcpListenerForFog(service)
}

async function _resolveFogTagValues (fogUuid, transaction) {
  const fog = await FogManager.findOneWithTags({ uuid: fogUuid }, transaction)
  if (!fog) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.INVALID_IOFOG_UUID, fogUuid))
  }
  if (fog.tags && fog.tags.length > 0) {
    return fog.tags.map((tag) => tag.value)
  }
  return []
}

/** Services that are reached on the router of this agent because it is their default bridge. */
async function _findServicesBridgedOnFog (fogUuid, transaction) {
  const services = await ServiceManager.findAllWithTags({}, transaction)
  if (services.length === 0) {
    return []
  }
  const defaultRouter = await RouterManager.findOne({ isDefault: true }, transaction)
  const runsDefaultRouter = !!defaultRouter && defaultRouter.iofogUuid === fogUuid
  return services.filter((service) => {
    const bridge = service.defaultBridge || Constants.DEFAULT_ROUTER_NAME
    return bridge === Constants.DEFAULT_ROUTER_NAME ? runsDefaultRouter : bridge === fogUuid
  })
}

async function recomputeServiceBridgeConfig (fogUuid, baseConfig, transaction) {
  // baseConfig must be freshly built from router DB state (connectors/upstreams), not stale MS JSON.
  let config = stripServiceDerivedBridges(baseConfig)

  const tagValues = await _resolveFogTagValues(fogUuid, transaction)
  const serviceTags = await IofogService._extractServiceTags(tagValues)
  const services = [
    ...await _findServicesBridgedOnFog(fogUuid, transaction),
    ...await IofogService._findMatchingServices(serviceTags, transaction)
  ]
  for (const service of services) {
    const listenerConfig = buildTcpListenerForService(service)
    config = IofogService._mergeTcpListener(config, listenerConfig)
  }

  await _persistRouterConfigIfPresent(fogUuid, config, transaction)
  return config
}

async function _persistRouterConfigIfPresent (fogUuid, config, transaction) {
  const fog = await FogManager.findOne({ uuid: fogUuid }, transaction)
  if (!fog) {
    return
  }

  const application = await ensureSystemApplication(fog, transaction)
  const routerName = getSystemMicroserviceName('router')
  const routerMicroservice = await MicroserviceManager.findOne({
    name: routerName,
    applicationId: application.id
  }, transaction)
  if (!routerMicroservice) {
    return
  }

  await MicroserviceManager.update(
    { uuid: routerMicroservice.uuid },
    { config: JSON.stringify(config) },
    transaction
  )
  await ChangeTrackingService.update(fogUuid, ChangeTrackingService.events.microserviceConfig, transaction)
}

module.exports = {
  isServiceDerivedBridgeKey,
  stripServiceDerivedBridges,
  buildTcpListenerForService,
  recomputeServiceBridgeConfig
}
