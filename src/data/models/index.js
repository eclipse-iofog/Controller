'use strict'

const fs = require('fs')
const path = require('path')
const Sequelize = require('sequelize')
const basename = path.basename(__filename)
const db = {}
const logger = require('../../logger')

const databaseProvider = require('../providers/database-factory')

// Initialize models after database is ready
const initializeModels = (sequelize) => {
  fs
    .readdirSync(__dirname)
    .filter((file) => {
      return (file.indexOf('.') !== 0) && (file !== basename) && (file.slice(-3) === '.js')
    })
    .forEach((file) => {
      const model = require(path.join(__dirname, file))(sequelize, Sequelize.DataTypes)
      db[model.name] = model
    })

  Object.keys(db).forEach((modelName) => {
    if (db[modelName].associate) {
      db[modelName].associate(db)
    }
  })

  db.sequelize = sequelize
  db.Sequelize = Sequelize
}

db.initDB = async (isStart) => {
  await databaseProvider.initDB(isStart)

  // Initialize models after database is ready
  initializeModels(databaseProvider.sequelize)

  if (isStart) {
    if (databaseProvider instanceof require('../providers/sqlite')) {
      const sqliteDbPath = databaseProvider.sequelize.options.storage
      logger.info('Running SQLite database migrations and seeders...')
      await databaseProvider.runVersionChainSQLite(sqliteDbPath)
    } else if (databaseProvider instanceof require('../providers/mysql')) {
      logger.info('Running MySQL database migrations and seeders...')
      await databaseProvider.runVersionChainMySQL(databaseProvider.sequelize)
    } else if (databaseProvider instanceof require('../providers/postgres')) {
      logger.info('Running PostgreSQL database migrations and seeders...')
      await databaseProvider.runVersionChainPostgres(databaseProvider.sequelize)
    }

    // Initialize RBAC cache version if it doesn't exist
    try {
      const RbacCacheVersionManager = require('../managers/rbac-cache-version-manager')
      const { runInTransaction } = require('../../helpers/transaction-runner')
      await runInTransaction(
        (transaction) => RbacCacheVersionManager.initializeVersion(transaction),
        { label: 'init-rbac-cache-version' }
      )
      logger.info('RBAC cache version initialized')
    } catch (error) {
      logger.warn(`Failed to initialize RBAC cache version: ${error.message}. Continuing...`)
    }

    // Initialize controller UUID
    try {
      const ClusterControllerService = require('../../services/cluster-controller-service')
      const { runInTransaction } = require('../../helpers/transaction-runner')
      await runInTransaction(
        (transaction) => ClusterControllerService.initializeControllerUuid(transaction),
        { label: 'init-controller-uuid' }
      )
      logger.info('Controller UUID initialized')
    } catch (error) {
      logger.warn(`Failed to initialize controller UUID: ${error.message}. Continuing...`)
    }

    // Configure system images (needs the controller UUID); the heartbeat job repeats this
    try {
      const { syncSystemImages } = require('../../services/system-image-service')
      const { runInTransaction } = require('../../helpers/transaction-runner')
      await runInTransaction(
        (transaction) => syncSystemImages(transaction),
        { label: 'init-system-images' }
      )
    } catch (error) {
      logger.warn(`Failed to configure system images: ${error.message}. Continuing...`)
    }

    const { initDbMetrics } = require('../../helpers/db-metrics')
    const { getProviderName, getWriteQueueDepth } = require('../../helpers/transaction-runner')
    initDbMetrics(databaseProvider.sequelize, getProviderName(), { getWriteQueueDepth })

    try {
      const { checkSqliteFogCountWarning } = require('../../helpers/sqlite-fog-warning')
      await checkSqliteFogCountWarning()
    } catch (error) {
      logger.warn(`Failed sqlite fog count warning check: ${error.message}. Continuing...`)
    }
  }
}

module.exports = db
