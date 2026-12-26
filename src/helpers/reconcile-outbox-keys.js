const crypto = require('crypto')

// Length of ReconcileOutbox.idempotency_key, which MySQL and PostgreSQL enforce
const MAX_KEY_LENGTH = 255

function stableHash (value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16)
}

function buildFogPlatformIdempotencyKey (payload = {}) {
  const { fogUuid, reason, specGeneration } = payload
  return `fp:${fogUuid}:${reason}:${specGeneration != null ? specGeneration : 'null'}`
}

function buildServicePlatformIdempotencyKey (payload = {}) {
  const { serviceName, reason, specSnapshot } = payload
  const snapshotPart = specSnapshot != null ? stableHash(specSnapshot) : 'null'
  return `sp:${serviceName}:${reason}:${snapshotPart}`
}

function buildNatsIdempotencyKey (payload = {}) {
  const {
    reason,
    applicationId,
    accountRuleId,
    userRuleId,
    fogUuids,
    microserviceUuid,
    mutationKind,
    authGeneration
  } = payload

  const scopeSuffix = [
    applicationId ?? 'null',
    accountRuleId ?? 'null',
    userRuleId ?? 'null',
    microserviceUuid ?? 'null',
    mutationKind ?? 'null',
    authGeneration ?? 'null'
  ].join(':')

  if (Array.isArray(fogUuids) && fogUuids.length > 0) {
    const sorted = [...fogUuids].sort().join(',')
    return `nats:${reason}:${scopeSuffix}:${sorted}`
  }

  return `nats:${reason}:${scopeSuffix}`
}

function buildAgentPropagationIdempotencyKey (payload = {}) {
  const { scope, catalogItemId, registryId, actions = [] } = payload

  if (scope === 'catalog') {
    if (actions.includes('propagate_registry_id')) {
      return `ap:catalog:${catalogItemId}:registry`
    }
    return `ap:catalog:${catalogItemId}:images`
  }

  if (scope === 'registry') {
    const microserviceActions = actions.includes('rebuild') || actions.includes('notify_microservices')
    if (microserviceActions) {
      return `ap:registry:${registryId}:microservices`
    }
    return 'ap:registry:registries'
  }

  throw new Error(`Cannot build agent propagation idempotency key for scope: ${scope}`)
}

function buildNatsPeerRemovalIdempotencyKey (payload = {}) {
  return `npr:${payload.serverName}`
}

function _buildKey (kind, payload) {
  switch (kind) {
    case 'fog_platform':
      return buildFogPlatformIdempotencyKey(payload)
    case 'service_platform':
      return buildServicePlatformIdempotencyKey(payload)
    case 'nats':
      return buildNatsIdempotencyKey(payload)
    case 'agent_propagation':
      return buildAgentPropagationIdempotencyKey(payload)
    case 'nats_peer_removal':
      return buildNatsPeerRemovalIdempotencyKey(payload)
    default:
      throw new Error(`Unknown reconcile outbox kind: ${kind}`)
  }
}

/** The key of an outbox row. A key that is too long, for example with many agents, ends with its hash. */
function buildIdempotencyKey (kind, payload = {}) {
  const key = _buildKey(kind, payload)
  if (key.length <= MAX_KEY_LENGTH) {
    return key
  }
  const hash = crypto.createHash('sha256').update(key).digest('hex')
  return `${key.slice(0, MAX_KEY_LENGTH - hash.length - 1)}:${hash}`
}

module.exports = {
  stableHash,
  buildFogPlatformIdempotencyKey,
  buildServicePlatformIdempotencyKey,
  buildNatsIdempotencyKey,
  buildAgentPropagationIdempotencyKey,
  buildNatsPeerRemovalIdempotencyKey,
  buildIdempotencyKey
}
