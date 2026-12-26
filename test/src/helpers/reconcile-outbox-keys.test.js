const { expect } = require('chai')
const crypto = require('crypto')
const {
  buildFogPlatformIdempotencyKey,
  buildServicePlatformIdempotencyKey,
  buildNatsIdempotencyKey,
  buildAgentPropagationIdempotencyKey,
  buildIdempotencyKey
} = require('../../../src/helpers/reconcile-outbox-keys')

describe('reconcile-outbox-keys', () => {
  it('builds stable fog platform keys', () => {
    const key = buildFogPlatformIdempotencyKey({
      fogUuid: 'fog-1',
      reason: 'spec-changed',
      specGeneration: 3
    })
    expect(key).to.equal('fp:fog-1:spec-changed:3')
  })

  it('builds one NATS peer removal key per server', () => {
    const key = buildIdempotencyKey('nats_peer_removal', { serverName: 'edge-1', fogUuid: 'fog-1', attempts: 3 })
    expect(key).to.equal('npr:edge-1')
  })

  it('builds service platform keys with snapshot hash', () => {
    const snapshot = { name: 'svc-a', resource: '10m' }
    const key = buildServicePlatformIdempotencyKey({
      serviceName: 'svc-a',
      reason: 'spec-changed',
      specSnapshot: snapshot
    })
    const expectedHash = crypto.createHash('sha256').update(JSON.stringify(snapshot)).digest('hex').slice(0, 16)
    expect(key).to.equal(`sp:svc-a:spec-changed:${expectedHash}`)
  })

  it('builds nats keys with sorted fog uuids', () => {
    const key = buildNatsIdempotencyKey({
      reason: 'cluster-routes-changed',
      applicationId: null,
      accountRuleId: null,
      userRuleId: null,
      fogUuids: ['b', 'a']
    })
    expect(key).to.equal('nats:cluster-routes-changed:null:null:null:null:null:null:a,b')
  })

  it('builds nats keys without fog uuids from scope fields', () => {
    const key = buildNatsIdempotencyKey({
      reason: 'account-created',
      applicationId: 42,
      accountRuleId: null,
      userRuleId: null
    })
    expect(key).to.equal('nats:account-created:42:null:null:null:null:null')
  })

  it('distinguishes distinct mutations via microserviceUuid and mutationKind', () => {
    const enableKey = buildNatsIdempotencyKey({
      reason: 'account-created',
      applicationId: 42,
      microserviceUuid: 'ms-a',
      mutationKind: 'access-enable'
    })
    const ruleKey = buildNatsIdempotencyKey({
      reason: 'account-created',
      applicationId: 42,
      microserviceUuid: 'ms-a',
      mutationKind: 'rule-change'
    })
    expect(enableKey).to.not.equal(ruleKey)
  })

  it('routes buildIdempotencyKey by kind', () => {
    expect(buildIdempotencyKey('fog_platform', { fogUuid: 'x', reason: 'delete' }))
      .to.equal('fp:x:delete:null')
  })

  it('keeps a key with many agents within the column length', () => {
    const fogUuids = Array.from({ length: 50 }, () => crypto.randomUUID())
    const build = (uuids, reason = 'cluster-routes-changed') => buildIdempotencyKey('nats', { reason, fogUuids: uuids })

    const key = build(fogUuids)
    expect(key).to.have.length(255)
    expect(key).to.match(/^nats:cluster-routes-changed:/)
    expect(build([...fogUuids].reverse())).to.equal(key)

    const lastSorted = [...fogUuids].sort().pop()
    expect(build(fogUuids.filter((uuid) => uuid !== lastSorted))).to.not.equal(key)
    expect(build(fogUuids, 'server-deleted')).to.not.equal(key)
  })

  it('leaves a key that just fits unchanged', () => {
    const build = (serverName) => buildIdempotencyKey('nats_peer_removal', { serverName })
    expect(build('a'.repeat(251))).to.equal(`npr:${'a'.repeat(251)}`)
    expect(build('a'.repeat(252))).to.match(/^npr:a+:[0-9a-f]{64}$/).and.to.have.length(255)
  })

  it('builds catalog image propagation keys', () => {
    const key = buildAgentPropagationIdempotencyKey({
      scope: 'catalog',
      catalogItemId: 7,
      actions: ['rebuild', 'notify_microservices']
    })
    expect(key).to.equal('ap:catalog:7:images')
  })

  it('builds catalog registry propagation keys', () => {
    const key = buildAgentPropagationIdempotencyKey({
      scope: 'catalog',
      catalogItemId: 7,
      actions: ['propagate_registry_id', 'rebuild', 'notify_microservices']
    })
    expect(key).to.equal('ap:catalog:7:registry')
  })

  it('builds registry global notify keys', () => {
    const key = buildAgentPropagationIdempotencyKey({
      scope: 'registry',
      registryId: 3,
      actions: ['notify_registries']
    })
    expect(key).to.equal('ap:registry:registries')
  })

  it('builds registry microservice propagation keys', () => {
    const key = buildAgentPropagationIdempotencyKey({
      scope: 'registry',
      registryId: 3,
      actions: ['rebuild', 'notify_microservices']
    })
    expect(key).to.equal('ap:registry:3:microservices')
  })

  it('routes agent_propagation through buildIdempotencyKey', () => {
    expect(buildIdempotencyKey('agent_propagation', {
      scope: 'registry',
      registryId: 9,
      actions: ['notify_registries']
    })).to.equal('ap:registry:registries')
  })
})
