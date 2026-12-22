const { expect } = require('chai')
const sinon = require('sinon')

const ClusterControllerService = require('../../../src/services/cluster-controller-service')
const NatsPeerService = require('../../../src/services/nats-peer-service')
const ReconcileOutboxManager = require('../../../src/data/managers/reconcile-outbox-manager')
const databaseProvider = require('../../../src/data/providers/database-factory')
const { PEER_STATE } = NatsPeerService
const { processDueRemovals } = require('../../../src/jobs/nats-peer-removal-job')

describe('nats-peer-removal-job', () => {
  def('sandbox', () => sinon.createSandbox())
  const now = 1_000_000_000

  const DAY = 24 * 60 * 60 * 1000

  const row = (id, payload) => ({ id, payload: JSON.stringify(payload) })

  beforeEach(() => {
    $sandbox.stub(databaseProvider, 'sequelize').value({
      transaction: (options, callback) => (callback || options)({}),
      getDialect: () => 'sqlite'
    })
    $sandbox.stub(ClusterControllerService, 'getCurrentControllerUuid').returns('controller-1')
    $sandbox.stub(ReconcileOutboxManager, 'findPendingNatsPeerRemovals')
    $sandbox.stub(ReconcileOutboxManager, 'update').resolves()
    $sandbox.stub(NatsPeerService, 'removeAgentPeer').resolves(PEER_STATE.OBSOLETE)
  })

  afterEach(() => $sandbox.restore())

  it('marks a finished removal as processed', async () => {
    const pending = row(1, { serverName: 'edge-1' })
    ReconcileOutboxManager.findPendingNatsPeerRemovals.resolves([pending])

    await processDueRemovals(now)

    const [query, update] = ReconcileOutboxManager.update.firstCall.args
    expect(query).to.eql({ id: 1, payload: pending.payload })
    expect(update.processedAt).to.be.a('date')
  })

  it('skips a removal that is not due, but names it as removed for the others', async () => {
    ReconcileOutboxManager.findPendingNatsPeerRemovals.resolves([
      row(1, { serverName: 'edge-1' }),
      row(2, { serverName: 'edge-2', nextAttemptAt: now + 1 })
    ])

    await processDueRemovals(now)

    expect(NatsPeerService.removeAgentPeer).to.have.been.calledOnceWith('edge-1', ['edge-1', 'edge-2'])
  })

  for (const [name, stub, reason] of [
    ['the server still runs', (removal) => removal.resolves(PEER_STATE.RUNNING), 'the server still runs'],
    ['the removal fails', (removal) => removal.rejects(new Error('no leader')), 'no leader']
  ]) {
    it(`waits longer before each retry when ${name}`, async () => {
      stub(NatsPeerService.removeAgentPeer)
      const delays = []
      let payload = { serverName: 'edge-1' }
      for (let attempt = 0; attempt < 8; attempt++) {
        ReconcileOutboxManager.findPendingNatsPeerRemovals.resolves([row(1, { ...payload, nextAttemptAt: undefined })])
        await processDueRemovals(now)
        const update = ReconcileOutboxManager.update.lastCall.args[1]
        expect(update.lastError).to.equal(reason)
        payload = JSON.parse(update.payload)
        delays.push((payload.nextAttemptAt - now) / 1000)
      }
      expect(delays).to.eql([15, 30, 60, 120, 240, 480, 600, 600])
    })
  }

  it('watches a removed peer every 10 minutes for 7 days, because it can join again', async () => {
    NatsPeerService.removeAgentPeer.resolves(PEER_STATE.GONE)
    ReconcileOutboxManager.findPendingNatsPeerRemovals.resolves([row(1, { serverName: 'edge-1' })])
    await processDueRemovals(now)
    const update = ReconcileOutboxManager.update.lastCall.args[1]
    expect(update.processedAt).to.equal(undefined)
    expect(update.lastError).to.equal(null)
    expect(JSON.parse(update.payload)).to.include({ watchedSince: now, nextAttemptAt: now + 600000 })

    ReconcileOutboxManager.findPendingNatsPeerRemovals.resolves([row(1, JSON.parse(update.payload))])
    await processDueRemovals(now + 8 * DAY)
    expect(ReconcileOutboxManager.update.lastCall.args[1].processedAt).to.be.a('date')
  })

  it('keeps a removal without a time limit while there is no cluster', async () => {
    NatsPeerService.removeAgentPeer.resolves(PEER_STATE.UNCLUSTERED)
    ReconcileOutboxManager.findPendingNatsPeerRemovals.resolves([row(1, { serverName: 'edge-1', watchedSince: now - 8 * DAY })])
    await processDueRemovals(now)
    const update = ReconcileOutboxManager.update.lastCall.args[1]
    expect(update.processedAt).to.equal(undefined)
    expect(JSON.parse(update.payload)).to.not.have.property('watchedSince')
  })

  it('gives up after 7 days', async () => {
    NatsPeerService.removeAgentPeer.rejects(new Error('no leader'))
    ReconcileOutboxManager.findPendingNatsPeerRemovals.resolves([
      row(1, { serverName: 'edge-1', watchedSince: now - 8 * DAY })
    ])

    await processDueRemovals(now)

    expect(ReconcileOutboxManager.update.firstCall.args[1].processedAt).to.be.a('date')
  })

  it('does nothing before the controller is registered', async () => {
    ClusterControllerService.getCurrentControllerUuid.returns(null)
    await processDueRemovals(now)
    expect(ReconcileOutboxManager.findPendingNatsPeerRemovals).to.not.have.been.called
  })
})
