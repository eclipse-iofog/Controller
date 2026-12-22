const config = require('../config')
const Constants = require('./constants')
const { createDedupeHostList } = require('./connect-endpoint-utils')

const HUB_POD_NAME_PATTERN = /^nats-(0|[1-9][0-9]*)$/

function isKubernetesControlPlane (cfg = config) {
  const controlPlane = process.env.CONTROL_PLANE || cfg.get('app.ControlPlane')
  return !!controlPlane && String(controlPlane).toLowerCase() === 'kubernetes'
}

/** The hosts to try, in order, to reach the hub from the Controller. */
function buildHubHostList (hub, cfg = config) {
  const { hosts, addHost } = createDedupeHostList()
  if (isKubernetesControlPlane(cfg)) {
    const namespace = process.env.CONTROLLER_NAMESPACE || cfg.get('app.namespace')
    if (namespace && namespace.trim().length > 0) {
      addHost(`${Constants.DEFAULT_NATS_K8S_SERVICE}.${namespace.trim()}.svc.cluster.local`)
    }
    addHost(hub.host)
    if (hosts.length === 0) {
      addHost(Constants.DEFAULT_NATS_K8S_SERVICE)
    }
    return hosts
  }
  addHost(Constants.NATS_BRIDGE_DNS_SAN)
  addHost(hub.host)
  return hosts
}

/** The ordinal of a hub pod name such as nats-2, or null for any other name. */
function hubPodOrdinal (name) {
  const match = HUB_POD_NAME_PATTERN.exec(String(name || ''))
  return match ? Number(match[1]) : null
}

module.exports = {
  buildHubHostList,
  hubPodOrdinal,
  isKubernetesControlPlane
}
