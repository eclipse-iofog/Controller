const ConfigMapManager = require('../data/managers/config-map-manager')
const MicroserviceManager = require('../data/managers/microservice-manager')
const VolumeMappingManager = require('../data/managers/volume-mapping-manager')
const CertificateService = require('./certificate-service')
const ConfigMapService = require('./config-map-service')
const VolumeMountService = require('./volume-mount-service')
const Constants = require('../helpers/constants')
const { Op } = require('sequelize')

const CA_RESOURCE_NAME = 'nats-client-ca'
const CA_FILE_NAME = 'ca.crt'
const CA_MOUNT_DIR = '/etc/nats/ca'
const CA_FILE_PATH = `${CA_MOUNT_DIR}/${CA_FILE_NAME}`

/** PEM certificate of the CA that signs the client port certificates of every NATS server. */
async function getClientCa (transaction) {
  const ca = await CertificateService.getCAEndpoint(Constants.DEFAULT_NATS_LOCAL_CA, transaction)
  return ca.data.certificate
}

/** Keeps a ConfigMap with the CA certificate only. The CA key is never copied. */
async function ensureCaConfigMap (transaction) {
  await CertificateService.ensureNatsLocalCA(transaction)
  const data = { [CA_FILE_NAME]: await getClientCa(transaction) }

  const existing = await ConfigMapManager.getConfigMap(CA_RESOURCE_NAME, transaction)
  if (!existing) {
    await ConfigMapService.createConfigMapEndpoint({ name: CA_RESOURCE_NAME, data, immutable: false, useVault: false }, transaction)
  } else if (!existing.data || existing.data[CA_FILE_NAME] !== data[CA_FILE_NAME]) {
    await ConfigMapService.updateConfigMapEndpoint(CA_RESOURCE_NAME, { data, immutable: false }, transaction)
  }
}

async function _ensureCaVolumeMount (iofogUuid, transaction) {
  try {
    await VolumeMountService.getVolumeMountEndpoint(CA_RESOURCE_NAME, transaction)
  } catch (error) {
    if (error.name !== 'NotFoundError') {
      throw error
    }
    await VolumeMountService.createVolumeMountEndpoint({ name: CA_RESOURCE_NAME, configMapName: CA_RESOURCE_NAME }, transaction)
  }
  const linkedFogUuids = await VolumeMountService.findVolumeMountedFogNodes(CA_RESOURCE_NAME, transaction)
  if (!linkedFogUuids.includes(iofogUuid)) {
    await VolumeMountService.linkVolumeMountEndpoint(CA_RESOURCE_NAME, [iofogUuid], transaction)
  }
}

const _caMapping = (microservice) => ({
  microserviceUuid: microservice.uuid,
  hostDestination: CA_RESOURCE_NAME,
  containerDestination: CA_MOUNT_DIR,
  type: 'volumeMount'
})

/** Mounts the CA read-only into a microservice. Returns true when the mapping is new. */
async function ensureCaMount (microservice, transaction) {
  await ensureCaConfigMap(transaction)
  await _ensureCaVolumeMount(microservice.iofogUuid, transaction)
  if (await VolumeMappingManager.findOne(_caMapping(microservice), transaction)) {
    return false
  }
  await VolumeMappingManager.create({ ..._caMapping(microservice), accessMode: 'ro' }, transaction)
  return true
}

/** Removes the CA from a microservice, and from its agent when no other microservice there uses it. */
async function removeCaMount (microservice, transaction) {
  await VolumeMappingManager.delete(_caMapping(microservice), transaction)
  if (!microservice.iofogUuid) {
    return
  }
  const otherUser = await MicroserviceManager.findOne({
    iofogUuid: microservice.iofogUuid,
    natsAccess: true,
    uuid: { [Op.ne]: microservice.uuid }
  }, transaction)
  if (otherUser) {
    return
  }
  try {
    await VolumeMountService.unlinkVolumeMountEndpoint(CA_RESOURCE_NAME, [microservice.iofogUuid], transaction)
  } catch (error) {
    if (error.name !== 'NotFoundError') {
      throw error
    }
  }
}

module.exports = {
  CA_FILE_PATH,
  CA_MOUNT_DIR,
  CA_RESOURCE_NAME,
  getClientCa,
  ensureCaConfigMap,
  ensureCaMount,
  removeCaMount
}
