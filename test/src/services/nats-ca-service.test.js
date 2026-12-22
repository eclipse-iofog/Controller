const { expect } = require('chai')
const sinon = require('sinon')

const NatsCaService = require('../../../src/services/nats-ca-service')
const MicroservicesService = require('../../../src/services/microservices-service')
const CertificateService = require('../../../src/services/certificate-service')
const ChangeTrackingService = require('../../../src/services/change-tracking-service')
const ConfigMapService = require('../../../src/services/config-map-service')
const VolumeMountService = require('../../../src/services/volume-mount-service')
const ConfigMapManager = require('../../../src/data/managers/config-map-manager')
const MicroserviceManager = require('../../../src/data/managers/microservice-manager')
const MicroserviceEnvManager = require('../../../src/data/managers/microservice-env-manager')
const NatsInstanceManager = require('../../../src/data/managers/nats-instance-manager')
const VolumeMappingManager = require('../../../src/data/managers/volume-mapping-manager')

describe('NATS client CA', () => {
  def('sandbox', () => sinon.createSandbox())
  const transaction = {}
  const microservice = { uuid: 'ms-1', iofogUuid: 'fog-1', natsAccess: true, natsCredsSecretName: 'nats-creds-app-ms' }

  beforeEach(() => {
    $sandbox.stub(CertificateService, 'ensureNatsLocalCA').resolves()
    $sandbox.stub(CertificateService, 'getCAEndpoint').resolves({ data: { certificate: 'CA-PEM', privateKey: 'CA-KEY' } })
    $sandbox.stub(ConfigMapManager, 'getConfigMap').resolves({ data: { 'ca.crt': 'CA-PEM' } })
    $sandbox.stub(ConfigMapService, 'createConfigMapEndpoint').resolves()
    $sandbox.stub(ConfigMapService, 'updateConfigMapEndpoint').resolves()
    $sandbox.stub(VolumeMountService, 'getVolumeMountEndpoint').resolves({})
    $sandbox.stub(VolumeMountService, 'findVolumeMountedFogNodes').resolves([])
    $sandbox.stub(VolumeMountService, 'linkVolumeMountEndpoint').resolves()
    $sandbox.stub(VolumeMountService, 'unlinkVolumeMountEndpoint').resolves()
    $sandbox.stub(VolumeMappingManager, 'findOne').resolves(null)
    $sandbox.stub(VolumeMappingManager, 'create').resolves()
    $sandbox.stub(VolumeMappingManager, 'delete').resolves()
    $sandbox.stub(MicroserviceManager, 'findOne').resolves(null)
    $sandbox.stub(MicroserviceManager, 'findAll').resolves([microservice])
    $sandbox.stub(MicroserviceManager, 'update').resolves()
    $sandbox.stub(ChangeTrackingService, 'update').resolves()
  })

  afterEach(() => $sandbox.restore())

  it('stores the CA certificate without the key', async () => {
    ConfigMapManager.getConfigMap.resolves(null)

    await NatsCaService.ensureCaConfigMap(transaction)

    const created = ConfigMapService.createConfigMapEndpoint.firstCall.args[0]
    expect(created.data).to.eql({ 'ca.crt': 'CA-PEM' })
    expect(JSON.stringify(created)).to.not.include('CA-KEY')
  })

  it('updates the ConfigMap only when the CA changed', async () => {
    await NatsCaService.ensureCaConfigMap(transaction)
    expect(ConfigMapService.updateConfigMapEndpoint).to.not.have.been.called

    ConfigMapManager.getConfigMap.resolves({ data: { 'ca.crt': 'OLD-PEM' } })
    await NatsCaService.ensureCaConfigMap(transaction)
    expect(ConfigMapService.updateConfigMapEndpoint).to.have.been.calledOnce
  })

  it('mounts the CA read-only and links it to the agent', async () => {
    expect(await NatsCaService.ensureCaMount(microservice, transaction)).to.equal(true)

    expect(VolumeMountService.linkVolumeMountEndpoint).to.have.been.calledOnceWith('nats-client-ca', ['fog-1'], transaction)
    expect(VolumeMappingManager.create.firstCall.args[0]).to.include({
      hostDestination: 'nats-client-ca', containerDestination: '/etc/nats/ca', accessMode: 'ro', type: 'volumeMount'
    })
  })

  it('unlinks the agent only when no other microservice there uses NATS', async () => {
    MicroserviceManager.findOne.resolves({ uuid: 'ms-2' })
    await NatsCaService.removeCaMount(microservice, transaction)
    expect(VolumeMountService.unlinkVolumeMountEndpoint).to.not.have.been.called

    MicroserviceManager.findOne.resolves(null)
    await NatsCaService.removeCaMount(microservice, transaction)
    expect(VolumeMountService.unlinkVolumeMountEndpoint).to.have.been.calledOnce
  })

  describe('refreshNatsConnectionSettingsForFog()', () => {
    let env

    beforeEach(() => {
      env = { NATS_SERVER_URL: 'nats://hub.example.com:4222' }
      $sandbox.stub(MicroserviceEnvManager, 'findOne').callsFake(async ({ key }) => env[key] ? { id: key, value: env[key] } : null)
      $sandbox.stub(MicroserviceEnvManager, 'create').callsFake(async ({ key, value }) => { env[key] = value })
      $sandbox.stub(MicroserviceEnvManager, 'update').callsFake(async ({ id }, { value }) => { env[id] = value })
      $sandbox.stub(NatsInstanceManager, 'findByFog').resolves(null)
      $sandbox.stub(NatsInstanceManager, 'findOne').resolves({ isHub: true, host: 'hub.example.com', serverPort: 4222 })
    })

    it('sets the CA path and URL once, with one rebuild', async () => {
      await MicroservicesService.refreshNatsConnectionSettingsForFog('fog-1', transaction)

      expect(env).to.eql({ NATS_CA_PATH: '/etc/nats/ca/ca.crt', NATS_SERVER_URL: 'tls://hub.example.com:4222' })
      expect(MicroserviceManager.update).to.have.been.calledOnceWith({ uuid: 'ms-1' }, { rebuild: true }, transaction)
      expect(await MicroservicesService.hasMissingNatsCaForFog('fog-1', transaction)).to.equal(false)

      VolumeMappingManager.findOne.resolves({ id: 1 })
      MicroserviceManager.update.resetHistory()
      await MicroservicesService.refreshNatsConnectionSettingsForFog('fog-1', transaction)
      expect(MicroserviceManager.update).to.not.have.been.called
    })

    it('still sets the CA path when there is no server to connect to', async () => {
      NatsInstanceManager.findOne.resolves(null)

      await MicroservicesService.refreshNatsConnectionSettingsForFog('fog-1', transaction)

      expect(env.NATS_CA_PATH).to.equal('/etc/nats/ca/ca.crt')
      expect(MicroserviceManager.update).to.have.been.calledOnceWith({ uuid: 'ms-1' }, { rebuild: true }, transaction)
    })
  })
})
