const os = require('os')
const config = require('../config')
const AppHelper = require('../helpers/app-helper')
const ErrorMessages = require('../helpers/error-messages')
const Errors = require('../helpers/errors')
const ClusterControllerManager = require('../data/managers/cluster-controller-manager')
const logger = require('../logger')
const TransactionDecorator = require('../decorators/transaction-decorator')
const Validator = require('../schemas')

// Store current controller UUID in module scope
let currentControllerUuid = null

// Set on shutdown, so that a late heartbeat does not mark this controller active again
let isStopping = false

// A controller that misses this many heartbeats no longer counts as running
const MISSED_HEARTBEATS_LIMIT = 3

async function initializeControllerUuid (transaction) {
  try {
    const host = process.env.CONTROLLER_HOST || process.env.HOSTNAME || os.hostname()
    const processId = process.pid

    // Try to find existing active controller on this host
    const existing = await ClusterControllerManager.findOne({
      host,
      isActive: true
    }, transaction)

    let uuid

    if (existing) {
      // Same host restarting - reuse UUID and update heartbeat
      uuid = existing.uuid
      logger.info(`Reusing existing UUID for host ${host}: ${uuid}`)

      await ClusterControllerManager.update(
        { uuid },
        {
          lastHeartbeat: new Date(),
          isActive: true,
          processId
        },
        transaction
      )
    } else {
      // New instance - generate UUID
      uuid = AppHelper.generateUUID()
      logger.info(`Generated new controller UUID: ${uuid} for host: ${host}`)

      await ClusterControllerManager.create({
        uuid,
        host,
        processId,
        lastHeartbeat: new Date(),
        isActive: true
      }, transaction)
    }

    // Store UUID in module scope
    currentControllerUuid = uuid
    isStopping = false

    return uuid
  } catch (error) {
    logger.error(`Failed to initialize controller UUID: ${error.message}`)
    throw error
  }
}

function getCurrentControllerUuid () {
  return currentControllerUuid
}

async function updateHeartbeat (uuid, transaction) {
  if (!uuid) {
    uuid = currentControllerUuid
  }

  if (!uuid) {
    logger.warn('Cannot update heartbeat: controller UUID not initialized')
    return
  }

  if (isStopping) {
    return
  }

  await ClusterControllerManager.update(
    { uuid },
    {
      lastHeartbeat: new Date(),
      isActive: true
    },
    transaction
  )
}

/**
 * True when no other running controller started before this one.
 */
async function isLongestRunningController (transaction) {
  if (!currentControllerUuid || isStopping) {
    return false
  }

  const maxHeartbeatAge = config.get('settings.controllerHeartbeatInterval', 30) * 1000 * MISSED_HEARTBEATS_LIMIT
  const oldestHeartbeat = Date.now() - maxHeartbeatAge
  const controllers = await ClusterControllerManager.findAll({ isActive: true }, transaction)
  const running = controllers
    .filter(({ uuid, lastHeartbeat }) => uuid === currentControllerUuid || new Date(lastHeartbeat).getTime() >= oldestHeartbeat)
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt) || (a.uuid < b.uuid ? -1 : 1))
  return running.length > 0 && running[0].uuid === currentControllerUuid
}

/**
 * Mark this controller inactive on shutdown, so that another one takes over without waiting for missed heartbeats.
 */
async function deactivateCurrentController (transaction) {
  if (!currentControllerUuid) {
    return
  }

  isStopping = true
  await ClusterControllerManager.update({ uuid: currentControllerUuid }, { isActive: false }, transaction)
}

async function listClusterControllers (includeInactive, transaction) {
  const where = includeInactive ? {} : { isActive: true }
  const controllers = await ClusterControllerManager.findAll(where, transaction)
  return controllers.map(controller => ({
    uuid: controller.uuid,
    host: controller.host,
    processId: controller.processId,
    lastHeartbeat: controller.lastHeartbeat,
    isActive: controller.isActive,
    createdAt: controller.createdAt,
    updatedAt: controller.updatedAt
  }))
}

async function getClusterController (uuid, transaction) {
  const controller = await ClusterControllerManager.findOne({ uuid }, transaction)
  if (!controller) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.CLUSTER_CONTROLLER_NOT_FOUND))
  }
  return {
    uuid: controller.uuid,
    host: controller.host,
    processId: controller.processId,
    lastHeartbeat: controller.lastHeartbeat,
    isActive: controller.isActive,
    createdAt: controller.createdAt,
    updatedAt: controller.updatedAt
  }
}

async function updateClusterController (uuid, data, transaction) {
  await Validator.validate(data, Validator.schemas.clusterControllerUpdate)

  const controller = await ClusterControllerManager.findOne({ uuid }, transaction)
  if (!controller) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.CLUSTER_CONTROLLER_NOT_FOUND))
  }

  const updateData = AppHelper.deleteUndefinedFields({
    host: data.host
  })

  await ClusterControllerManager.update({ uuid }, updateData, transaction)
  return getClusterController(uuid, transaction)
}

async function deleteClusterController (uuid, transaction) {
  const controller = await ClusterControllerManager.findOne({ uuid }, transaction)
  if (!controller) {
    throw new Errors.NotFoundError(AppHelper.formatMessage(ErrorMessages.CLUSTER_CONTROLLER_NOT_FOUND))
  }

  // Soft delete: mark as inactive instead of deleting (for audit trail)
  await ClusterControllerManager.update(
    { uuid },
    { isActive: false },
    transaction
  )
  return { uuid }
}

module.exports = {
  initializeControllerUuid: TransactionDecorator.generateTransaction(initializeControllerUuid),
  getCurrentControllerUuid,
  updateHeartbeat: TransactionDecorator.generateTransaction(updateHeartbeat),
  isLongestRunningController: TransactionDecorator.generateTransaction(isLongestRunningController),
  deactivateCurrentController: TransactionDecorator.generateTransaction(deactivateCurrentController),
  listClusterControllers: TransactionDecorator.generateTransaction(listClusterControllers),
  getClusterController: TransactionDecorator.generateTransaction(getClusterController),
  updateClusterController: TransactionDecorator.generateTransaction(updateClusterController),
  deleteClusterController: TransactionDecorator.generateTransaction(deleteClusterController)
}
