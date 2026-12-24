const NatsService = require('../services/nats-service')
const logger = require('../logger')

const INTERVAL_MS = 60 * 1000

async function run () {
  try {
    await NatsService.repairK8sHubJwtBundle()
  } catch (error) {
    logger.error({ err: error, msg: 'NATS hub account bundle check failed' })
  } finally {
    setTimeout(run, INTERVAL_MS)
  }
}

module.exports = {
  run
}
