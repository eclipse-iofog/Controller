const config = require('../config')
const dbMetrics = require('./db-metrics')

const DEFAULT_MAX_RETRIES = 5
const CONFIG_DEFAULT_MAX_RETRIES = 8
const CONFIG_DEFAULT_BASE_MS = 25

function isSqliteBusyError (error) {
  if (!error) {
    return false
  }
  const messages = [
    error.message,
    error.parent && error.parent.message,
    error.original && error.original.message
  ]
  return messages.some((message) => message && message.indexOf('SQLITE_BUSY') !== -1)
}

/**
 * The database ended a transaction because of a parallel one: a deadlock (PostgreSQL 40P01, MySQL and
 * MariaDB 1213), or a row that changed after the transaction had read it (MariaDB 1020).
 */
function isDeadlockError (error) {
  const causes = error ? [error, error.parent, error.original] : []
  return causes.some((cause) => cause && (cause.code === '40P01' || cause.errno === 1213 || cause.errno === 1020))
}

const retryErrors = new WeakMap()

/**
 * Makes the whole transaction run again, also when code between the query and the end of the
 * transaction ignores the error or replaces it with another one.
 */
function markForRetry (transaction, error) {
  if (transaction && !retryErrors.has(transaction)) {
    retryErrors.set(transaction, error)
  }
}

/** Runs fn in the transaction that begin starts. Fails with the marked error, if there is one. */
async function runMarkedTransaction (begin, fn) {
  let current
  try {
    return await begin(async (transaction) => {
      current = transaction
      const result = await fn(transaction)
      if (retryErrors.has(transaction)) {
        throw retryErrors.get(transaction)
      }
      return result
    })
  } catch (error) {
    const marked = current && retryErrors.get(current)
    if (marked) {
      marked.retryTransaction = true
      throw marked
    }
    throw error
  }
}

/** Marks a transaction as soon as one of its queries reports a deadlock. */
function markDeadlocks (sequelize) {
  const query = sequelize.query
  sequelize.query = async function (sql, options) {
    try {
      return await query.apply(this, arguments)
    } catch (error) {
      if (options && isDeadlockError(error)) {
        markForRetry(options.transaction, error)
      }
      throw error
    }
  }
}

/** Errors after which the whole transaction can be run again. */
function isRetryableDbError (error) {
  return isSqliteBusyError(error) || isDeadlockError(error) || Boolean(error && error.retryTransaction)
}

function sleep (ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function getRetryDefaults () {
  return {
    maxRetries: config.get('settings.dbBusyRetryMaxAttempts', CONFIG_DEFAULT_MAX_RETRIES),
    baseMs: config.get('settings.dbBusyRetryBaseMs', CONFIG_DEFAULT_BASE_MS)
  }
}

/**
 * Retry an async DB operation when SQLite reports SQLITE_BUSY (same semantics as TransactionDecorator queue retries),
 * or when mysql/postgres ended its transaction because of a deadlock. No-op for other errors.
 * fn runs again from the start, so it must not depend on what an earlier run changed in its input.
 */
async function withDbBusyRetry (fn, options = {}) {
  const defaults = getRetryDefaults()
  const maxRetries = options.maxRetries != null ? options.maxRetries : defaults.maxRetries
  const baseMs = options.baseMs != null ? options.baseMs : defaults.baseMs
  let attempt = 0

  while (true) {
    try {
      return await fn()
    } catch (error) {
      if (attempt >= maxRetries || !isRetryableDbError(error)) {
        throw error
      }
      attempt++
      dbMetrics.recordBusyRetry(options.label)
      const delayMs = baseMs * Math.pow(2, attempt - 1) + Math.floor(Math.random() * baseMs)
      await sleep(delayMs)
    }
  }
}

module.exports = {
  CONFIG_DEFAULT_BASE_MS,
  CONFIG_DEFAULT_MAX_RETRIES,
  DEFAULT_MAX_RETRIES,
  getRetryDefaults,
  isDeadlockError,
  isSqliteBusyError,
  markDeadlocks,
  markForRetry,
  runMarkedTransaction,
  withDbBusyRetry
}
