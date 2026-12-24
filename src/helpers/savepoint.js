const databaseProvider = require('../data/providers/database-factory')
const logger = require('../logger')

const SAVEPOINT_NAME = 'sp_with_savepoint'

/**
 * Run fn inside a savepoint of an open transaction. When fn fails, only its own writes are
 * undone and the transaction stays usable. Without this, PostgreSQL refuses every later
 * statement of the transaction. Rethrows the error of fn. Calls can't be nested.
 */
async function withSavepoint (transaction, fn) {
  const sequelize = databaseProvider.sequelize
  await sequelize.query(`SAVEPOINT ${SAVEPOINT_NAME}`, { transaction })
  try {
    const result = await fn()
    await sequelize.query(`RELEASE SAVEPOINT ${SAVEPOINT_NAME}`, { transaction })
    return result
  } catch (error) {
    try {
      await sequelize.query(`ROLLBACK TO SAVEPOINT ${SAVEPOINT_NAME}`, { transaction })
      await sequelize.query(`RELEASE SAVEPOINT ${SAVEPOINT_NAME}`, { transaction })
    } catch (rollbackError) {
      // The database ended the whole transaction, for example after a MySQL deadlock.
      logger.error(`Rollback to savepoint failed after: ${error.message}`)
      throw rollbackError
    }
    throw error
  }
}

module.exports = {
  withSavepoint
}
