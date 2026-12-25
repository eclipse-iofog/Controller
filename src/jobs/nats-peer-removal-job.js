const ClusterControllerService = require('../services/cluster-controller-service')
const NatsPeerService = require('../services/nats-peer-service')
const ReconcileOutboxManager = require('../data/managers/reconcile-outbox-manager')
const { runInTransaction, PRIORITY_BACKGROUND } = require('../helpers/transaction-runner')
const logger = require('../logger')

const { PEER_STATE } = NatsPeerService

const INTERVAL_MS = 5 * 1000
const BATCH_SIZE = 10
const BASE_RETRY_MS = 15 * 1000
const MAX_RETRY_MS = 10 * 60 * 1000
// A server whose agent was offline can come back and join again, so a removed peer is watched.
const WATCH_MS = 7 * 24 * 60 * 60 * 1000

async function run () {
  try {
    await processDueRemovals()
  } catch (error) {
    logger.error({ err: error, msg: 'NATS peer removal job error' })
  } finally {
    setTimeout(run, INTERVAL_MS)
  }
}

function inTransaction (label, callback) {
  return runInTransaction(callback, { priority: PRIORITY_BACKGROUND, label: `natsPeerRemoval.${label}` })
}

// Matching the payload keeps a request that was queued again in the meantime.
function updateRow (row, values) {
  return inTransaction('update', (transaction) => ReconcileOutboxManager.update(
    { id: row.id, payload: row.payload },
    values,
    transaction
  ))
}

function finish (row) {
  return updateRow(row, { processedAt: new Date(), lastError: null })
}

function checkAgain (row, payload, reason, now) {
  const attempts = (payload.attempts || 0) + 1
  const wait = reason ? Math.min(MAX_RETRY_MS, BASE_RETRY_MS * 2 ** Math.min(attempts - 1, 10)) : MAX_RETRY_MS
  return updateRow(row, {
    payload: JSON.stringify({ ...payload, attempts, nextAttemptAt: now + wait }),
    lastError: reason
  })
}

async function processRemoval (row, payload, removedNames, now) {
  let state = null
  let reason = null
  try {
    state = await NatsPeerService.removeAgentPeer(payload.serverName, removedNames)
    reason = state === PEER_STATE.RUNNING ? 'the server still runs' : null
  } catch (error) {
    reason = error.message
    logger.warn(`JetStream peer ${payload.serverName} not removed yet: ${reason}`)
  }

  if (state === PEER_STATE.OBSOLETE) {
    return finish(row)
  }
  if (state === PEER_STATE.UNCLUSTERED) {
    // Nothing to remove until the next server joins, however long that takes.
    return checkAgain(row, { serverName: payload.serverName, fogUuid: payload.fogUuid }, null, now)
  }
  const watchedSince = payload.watchedSince || now
  if (now - watchedSince <= WATCH_MS) {
    return checkAgain(row, { ...payload, watchedSince }, reason, now)
  }
  if (state !== PEER_STATE.GONE) {
    logger.error(`Gave up removing JetStream peer ${payload.serverName} after 7 days: ${reason}. Remove it with the NATS CLI.`)
  }
  return finish(row)
}

async function processDueRemovals (now = Date.now()) {
  if (!ClusterControllerService.getCurrentControllerUuid()) {
    return
  }
  const rows = await inTransaction('find', (transaction) => ReconcileOutboxManager.findPendingNatsPeerRemovals(transaction))
  const pending = rows.map((row) => ({ row, payload: ReconcileOutboxManager.parsePayload(row) }))
  const removedNames = pending.map(({ payload }) => payload.serverName)
  const due = pending.filter(({ payload }) => !payload.nextAttemptAt || payload.nextAttemptAt <= now).slice(0, BATCH_SIZE)

  for (const { row, payload } of due) {
    await processRemoval(row, payload, removedNames, now)
  }
}

module.exports = {
  run,
  processDueRemovals
}
