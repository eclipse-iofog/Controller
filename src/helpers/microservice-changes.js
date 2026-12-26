'use strict'

const { isDeepStrictEqual } = require('util')

const { VOLUME_MAPPING_DEFAULT } = require('./constants')
const { PRIVATE_SCOPE } = require('./volume-mapping-scope')

/** Null, undefined and an empty string all mean that a column is not set. */
function _emptyToNull (value) {
  return value === undefined || value === '' ? null : value
}

/** True when an update sets a column to another value. A field that is not in the update is no change. */
function scalarChanged (next, current) {
  return next !== undefined && _emptyToNull(next) !== _emptyToNull(current)
}

/** MySQL returns numbers of FLOAT columns with six digits only, so 1048576 is read back as 1048580. */
function numberChanged (next, current) {
  if (!scalarChanged(next, current)) {
    return false
  }
  return typeof next !== 'number' || Number(next.toPrecision(6)) !== current
}

function _parseAnnotations (raw) {
  if (!raw) {
    return {}
  }
  try {
    return JSON.parse(raw)
  } catch (error) {
    return raw
  }
}

function annotationsChanged (next, current) {
  return next !== undefined && !isDeepStrictEqual(_parseAnnotations(next), _parseAnnotations(current))
}

/** Compares two lists after mapping each entry to the values that matter. The order counts. */
function _listChanged (next, current, project) {
  return !isDeepStrictEqual(next.map(project), current.map(project))
}

function listChanged (next, current) {
  return _listChanged(next, current, (item) => item)
}

function envChanged (next, current) {
  return _listChanged(next, current, (env) => [
    env.key,
    _emptyToNull(env.value),
    _emptyToNull(env.valueFromSecret),
    _emptyToNull(env.valueFromConfigMap)
  ])
}

function volumeMappingsChanged (next, current) {
  return _listChanged(next, current, (mapping) => [
    mapping.hostDestination,
    mapping.containerDestination,
    _emptyToNull(mapping.accessMode),
    mapping.type || VOLUME_MAPPING_DEFAULT,
    mapping.scope || PRIVATE_SCOPE
  ])
}

/** Compares ports of an update with stored port mappings. */
function portsChanged (next, current) {
  return !isDeepStrictEqual(
    next.map((port) => [port.internal, port.external, (port.protocol || '').toLowerCase() === 'udp']),
    current.map((port) => [port.portInternal, port.portExternal, !!port.isUdp])
  )
}

function extraHostsChanged (next, current) {
  return _listChanged(next, current, (host) => [
    host.name,
    host.templateType,
    host.template,
    _emptyToNull(host.value),
    _emptyToNull(host.targetMicroserviceUuid),
    _emptyToNull(host.targetFogUuid)
  ])
}

/** Compares two health checks in their stored form. One without a test counts as none. */
function healthCheckChanged (next, current) {
  const project = (healthCheck) => healthCheck && healthCheck.test
    ? [
        healthCheck.test,
        _emptyToNull(healthCheck.interval),
        _emptyToNull(healthCheck.timeout),
        _emptyToNull(healthCheck.startPeriod),
        _emptyToNull(healthCheck.startInterval),
        _emptyToNull(healthCheck.retries)
      ]
    : null
  return !isDeepStrictEqual(project(next), project(current))
}

module.exports = {
  annotationsChanged,
  envChanged,
  extraHostsChanged,
  healthCheckChanged,
  listChanged,
  numberChanged,
  portsChanged,
  scalarChanged,
  volumeMappingsChanged
}
