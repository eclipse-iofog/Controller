const BaseManager = require('./base-manager')
const models = require('../models')
const NatsAccountDeleteClaim = models.NatsAccountDeleteClaim

class NatsAccountDeleteClaimManager extends BaseManager {
  getEntity () {
    return NatsAccountDeleteClaim
  }
}

module.exports = new NatsAccountDeleteClaimManager()
