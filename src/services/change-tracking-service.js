const { randomInt } = require('crypto')
const moment = require('moment')

const ChangeTrackingManager = require('../data/managers/change-tracking-manager')

const events = Object.freeze({
  clean: {
    config: false,
    version: false,
    reboot: false,
    deleteNode: false,
    microserviceList: false,
    microserviceConfig: false,
    registries: false,
    tunnel: false,
    prune: false,
    routerChanged: false,
    volumeMounts: false,
    execSessions: false,
    models: false,
    runtimeClasses: false,
    microserviceModels: false,
    knowledge: false,
    microserviceKnowledge: false
  },
  microserviceFull: {
    microserviceConfig: true,
    microserviceList: true,
    microserviceModels: true
  },
  microserviceCommon: {
    microserviceConfig: true,
    microserviceList: true,
    microserviceModels: true
  },
  microserviceList: {
    microserviceList: true
  },
  microserviceConfig: {
    microserviceConfig: true
  },
  version: {
    version: true
  },
  reboot: {
    reboot: true
  },
  deleteNode: {
    deleteNode: true
  },
  registries: {
    registries: true
  },
  tunnel: {
    tunnel: true
  },
  routerChanged: {
    routerChanged: true
  },
  config: {
    config: true
  },
  prune: {
    prune: true
  },
  volumeMounts: {
    volumeMounts: true
  },
  microserviceExecSessions: {
    execSessions: true
  },
  microserviceLogs: {
    microserviceLogs: true
  },
  fogLogs: {
    fogLogs: true
  },
  models: {
    models: true
  },
  runtimeClasses: {
    runtimeClasses: true
  },
  microserviceModels: {
    microserviceModels: true
  },
  knowledge: {
    knowledge: true
  },
  microserviceKnowledge: {
    microserviceKnowledge: true
  }
})

async function create (ioFogUuid, transaction) {
  await ChangeTrackingManager.create({ iofogUuid: ioFogUuid, lastUpdated: moment().toISOString() }, transaction)
}

async function update (ioFogUuid, data, transaction) {
  await ChangeTrackingManager.create({ ...data, iofogUuid: ioFogUuid, lastUpdated: moment().toISOString() }, transaction)
}

async function updateIfChanged (ioFogUuid, data, transaction) {
  await ChangeTrackingManager.create({ ...data, iofogUuid: ioFogUuid, lastUpdated: moment().toISOString() }, transaction)
}

// The time of a change that the agent has read has nine decimals instead of three
const READ_TIME = /\.\d{9}Z$/

/** A time for the changes that are read now, later than the ones of all earlier reads of these changes. */
function _nextReadTime (changes) {
  const latest = Math.max(0, ...changes.filter(_isRead).map(({ lastUpdated }) => Date.parse(lastUpdated)))
  return moment(Math.max(Date.now(), latest + 1)).toISOString().replace('Z', `${randomInt(1e5, 1e6)}Z`)
}

function _isRead (change) {
  return READ_TIME.test(change.lastUpdated)
}

/**
 * Calls fn with the ids, one by one. With a list of ids, MySQL can read and lock the whole table, and would
 * then wait for changes that are still being saved, also of other agents. An agent that was offline for long
 * can have thousands of changes: these go in small parts, because so many statements would take too long.
 */
async function _forEachPart (changes, fn) {
  let done = 0
  while (done < changes.length) {
    // the parts get smaller at the end, because deleted rows make the table smaller too
    const left = changes.length - done
    const size = left <= 200 ? 1 : Math.min(100, Math.ceil(left / 20))
    await fn(changes.slice(done, done + size).map(({ id }) => id))
    done += size
  }
}

/**
 * Reads the changes of an agent and marks them as read, with a time that the agent sends back to clear
 * them. A change that is still being saved in another transaction can have an older time than the ones
 * read here, so the time of the change alone does not tell whether the agent has seen it.
 */
async function readForAgent (ioFogUuid, transaction) {
  const changes = await getByIoFogUuid(ioFogUuid, transaction)
  const unread = changes.filter((change) => !_isRead(change))
  if (changes.length > 0 && unread.length === 0) {
    return { changes, lastUpdated: changes.map((change) => change.lastUpdated).sort().pop() }
  }

  const lastUpdated = _nextReadTime(changes)
  await _forEachPart(unread, (id) => ChangeTrackingManager.update({ id }, { lastUpdated }, transaction))
  return { changes, lastUpdated }
}

/** Clears the changes that the agent had read when it got this lastUpdated value. */
async function resetIfNotUpdated (ioFogUuid, lastUpdated, transaction) {
  if (!lastUpdated) {
    return
  }
  // An agent can still send the time of a change that it read from an earlier Controller version
  const fromEarlierVersion = !_isRead({ lastUpdated })
  const changes = await getByIoFogUuid(ioFogUuid, transaction)
  const seen = changes.filter((change) => change.lastUpdated <= lastUpdated && (fromEarlierVersion || _isRead(change)))
  await _forEachPart(seen, (id) => ChangeTrackingManager.delete({ id }, transaction))
}

async function getByIoFogUuid (ioFogUuid, transaction) {
  return ChangeTrackingManager.findAll({ iofogUuid: ioFogUuid }, transaction)
}

module.exports = {
  events,
  create,
  update,
  updateIfChanged,
  getByIoFogUuid,
  readForAgent,
  resetIfNotUpdated
}
