const config = require('../config')
const logger = require('../logger')
const constants = require('../data/constants')
const ArchitectureManager = require('../data/managers/architecture-manager')
const CatalogItemManager = require('../data/managers/catalog-item-manager')
const CatalogItemImageManager = require('../data/managers/catalog-item-image-manager')
const ReconcileOutboxManager = require('../data/managers/reconcile-outbox-manager')
const TransactionDecorator = require('../decorators/transaction-decorator')
const ClusterControllerService = require('./cluster-controller-service')

const AUTO_DETECT_ARCHITECTURE_ID = 0

const SYSTEM_IMAGES = [
  { where: { name: constants.ROUTER_CATALOG_NAME, isPublic: false }, configKey: 'systemImages.router' },
  { where: { name: constants.DEBUG_CATALOG_NAME, isPublic: false }, configKey: 'systemImages.debug' },
  { where: { name: constants.NATS_CATALOG_NAME }, configKey: 'systemImages.nats' }
]

async function _syncCatalogItem ({ where, configKey }, architectures, transaction) {
  const catalogItem = await CatalogItemManager.findOne(where, transaction)
  if (!catalogItem) {
    logger.warn(`Catalog item not found for ${where.name}, skipping image configuration`)
    return
  }

  const images = config.get(configKey, {}) || {}
  const rows = await CatalogItemImageManager.findAll({ catalogItemId: catalogItem.id }, transaction)
  let changed = false
  for (const { id: archId } of architectures) {
    if (archId === AUTO_DETECT_ARCHITECTURE_ID) {
      continue
    }
    const containerImage = images[archId] || ''
    if (rows.some((row) => row.archId === archId && row.containerImage !== containerImage)) {
      await CatalogItemImageManager.update({ catalogItemId: catalogItem.id, archId }, { containerImage }, transaction)
      changed = true
    }
  }

  if (changed) {
    logger.info(`Updated the ${where.name} images in the catalog from the configuration of this Controller`)
    await ReconcileOutboxManager.enqueueAgentPropagation({
      scope: 'catalog',
      reason: 'images_updated',
      catalogItemId: catalogItem.id,
      actions: ['rebuild', 'notify_microservices']
    }, transaction)
  }
}

/**
 * Write the configured router, debug and NATS images to the catalog and tell the agents about a change.
 * Controllers that share a database can have different images during a rollout, so only the
 * longest-running one writes. A Controller that starts and stops again leaves the catalog as it was.
 */
async function syncSystemImages (transaction) {
  if (!await ClusterControllerService.isLongestRunningController(transaction)) {
    logger.debug('Another Controller has been running longer, leaving the system images to it')
    return
  }

  const architectures = await ArchitectureManager.findAll({}, transaction)
  for (const systemImage of SYSTEM_IMAGES) {
    await _syncCatalogItem(systemImage, architectures, transaction)
  }
}

module.exports = {
  syncSystemImages: TransactionDecorator.generateTransaction(syncSystemImages)
}
