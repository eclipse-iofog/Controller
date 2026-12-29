const { expect } = require('chai')
const sinon = require('sinon')

const ClusterControllerService = require('../../../src/services/cluster-controller-service')
const FogPlatformSpecManager = require('../../../src/data/managers/fog-platform-spec-manager')
const FogPlatformStatusManager = require('../../../src/data/managers/fog-platform-status-manager')
const FogPlatformReconcileTaskManager = require('../../../src/data/managers/fog-platform-reconcile-task-manager')
const ServicePlatformReconcileTaskManager = require('../../../src/data/managers/service-platform-reconcile-task-manager')
const FogManager = require('../../../src/data/managers/iofog-manager')
const ServiceManager = require('../../../src/data/managers/service-manager')
const RouterManager = require('../../../src/data/managers/router-manager')
const RouterConnectionManager = require('../../../src/data/managers/router-connection-manager')
const NatsInstanceManager = require('../../../src/data/managers/nats-instance-manager')
const IofogService = require('../../../src/services/iofog-service')
const MicroservicesService = require('../../../src/services/microservices-service')
const CertificateManager = require('../../../src/data/managers/certificate-manager')
const ServicesService = require('../../../src/services/services-service')
const K8sClient = require('../../../src/utils/k8s-client')
const databaseProvider = require('../../../src/data/providers/database-factory')
const FogPlatformSweepJob = require('../../../src/jobs/fog-platform-sweep-job')

describe('fog-platform-sweep-job', () => {
  def('sandbox', () => sinon.createSandbox())
  const transaction = {}

  afterEach(() => $sandbox.restore())

  it('skips sweep when controller uuid is not initialized', async () => {
    $sandbox.stub(ClusterControllerService, 'getCurrentControllerUuid').returns(null)
    $sandbox.stub(FogPlatformSpecManager, 'findAll')

    const result = await FogPlatformSweepJob.runSweep(transaction)

    expect(result).to.eql({ fogEnqueued: 0, serviceEnqueued: 0 })
    expect(FogPlatformSpecManager.findAll).to.not.have.been.called
  })

  it('enqueues fog reconcile on generation drift', async () => {
    $sandbox.stub(ClusterControllerService, 'getCurrentControllerUuid').returns('controller-1')
    $sandbox.stub(FogPlatformSpecManager, 'findAll').resolves([{ fogUuid: 'fog-1', generation: 3 }])
    $sandbox.stub(FogPlatformSpecManager, 'getParsedSpec').resolves({
      fogUuid: 'fog-1',
      generation: 3,
      spec: { routerMode: 'edge', natsMode: 'leaf' }
    })
    $sandbox.stub(FogPlatformStatusManager, 'getParsedStatus').resolves({
      phase: 'Ready',
      observedGeneration: 2
    })
    $sandbox.stub(FogPlatformReconcileTaskManager, 'getEntity').returns({
      findOne: $sandbox.stub().resolves(null)
    })
    $sandbox.stub(FogPlatformReconcileTaskManager, 'enqueueFogPlatformReconcileTask').resolves()
    $sandbox.stub(ServiceManager, 'findAllWithTags').resolves([])

    const result = await FogPlatformSweepJob.runSweep(transaction)

    expect(result.fogEnqueued).to.equal(1)
    expect(FogPlatformReconcileTaskManager.enqueueFogPlatformReconcileTask).to.have.been.calledWith({
      fogUuid: 'fog-1',
      reason: 'periodic-sweep',
      specGeneration: 3
    }, transaction)
  })

  it('enqueues service reconcile when provisioning failed without active task', async () => {
    $sandbox.stub(ClusterControllerService, 'getCurrentControllerUuid').returns('controller-1')
    $sandbox.stub(FogPlatformSpecManager, 'findAll').resolves([])
    $sandbox.stub(ServiceManager, 'findAllWithTags').resolves([{
      name: 'api-gateway',
      type: 'microservice',
      resource: 'app.ms',
      bridgePort: 12345,
      targetPort: 8080,
      provisioningStatus: 'failed',
      tags: [{ value: 'site-a' }]
    }])
    $sandbox.stub(ServicePlatformReconcileTaskManager, 'getEntity').returns({
      findOne: $sandbox.stub().resolves(null)
    })
    $sandbox.stub(ServicePlatformReconcileTaskManager, 'enqueueServicePlatformReconcileTask').resolves()

    const result = await FogPlatformSweepJob.runSweep(transaction)

    expect(result.serviceEnqueued).to.equal(1)
    expect(ServicePlatformReconcileTaskManager.enqueueServicePlatformReconcileTask).to.have.been.calledWith({
      serviceName: 'api-gateway',
      reason: 'periodic-sweep',
      specSnapshot: sinon.match({
        name: 'api-gateway',
        tags: ['site-a']
      })
    }, transaction)
  })

  it('does not enqueue fog reconcile while delete is in progress', async () => {
    $sandbox.stub(ClusterControllerService, 'getCurrentControllerUuid').returns('controller-1')
    $sandbox.stub(FogPlatformSpecManager, 'findAll').resolves([{ fogUuid: 'fog-1', generation: 2 }])
    $sandbox.stub(FogPlatformSpecManager, 'getParsedSpec').resolves({
      fogUuid: 'fog-1',
      generation: 2,
      spec: { routerMode: 'edge', natsMode: 'leaf' }
    })
    $sandbox.stub(FogPlatformStatusManager, 'getParsedStatus').resolves({ phase: 'Deleting' })
    $sandbox.stub(FogPlatformReconcileTaskManager, 'enqueueFogPlatformReconcileTask')
    $sandbox.stub(ServiceManager, 'findAllWithTags').resolves([])

    const result = await FogPlatformSweepJob.runSweep(transaction)

    expect(result.fogEnqueued).to.equal(0)
    expect(FogPlatformReconcileTaskManager.enqueueFogPlatformReconcileTask).to.not.have.been.called
  })

  describe('runSweep transaction consistency', () => {
    it('uses the same transaction for drift check and enqueue', async () => {
      const sharedTransaction = { id: 'sweep-tx' }

      $sandbox.stub(ClusterControllerService, 'getCurrentControllerUuid').returns('controller-1')
      $sandbox.stub(FogPlatformSpecManager, 'findAll').resolves([{ fogUuid: 'fog-1', generation: 3 }])
      $sandbox.stub(FogPlatformSpecManager, 'getParsedSpec').resolves({
        fogUuid: 'fog-1',
        generation: 3,
        spec: { routerMode: 'edge', natsMode: 'leaf' }
      })
      $sandbox.stub(FogPlatformStatusManager, 'getParsedStatus').resolves({
        phase: 'Ready',
        observedGeneration: 2
      })
      $sandbox.stub(FogPlatformReconcileTaskManager, 'getEntity').returns({
        findOne: $sandbox.stub().resolves(null)
      })
      $sandbox.stub(FogPlatformReconcileTaskManager, 'enqueueFogPlatformReconcileTask').resolves()
      $sandbox.stub(ServiceManager, 'findAllWithTags').resolves([])

      await FogPlatformSweepJob.runSweep(sharedTransaction)

      expect(FogPlatformStatusManager.getParsedStatus).to.have.been.calledWith('fog-1', sharedTransaction)
      expect(FogPlatformReconcileTaskManager.enqueueFogPlatformReconcileTask).to.have.been.calledWith(
        sinon.match({ fogUuid: 'fog-1' }),
        sharedTransaction
      )
    })
  })

  describe('shouldEnqueueFogSweep()', () => {
    it('detects missing runtime rows', async () => {
      $sandbox.stub(FogPlatformSpecManager, 'getParsedSpec').resolves({
        generation: 1,
        spec: { routerMode: 'edge', natsMode: 'none' }
      })
      $sandbox.stub(FogPlatformStatusManager, 'getParsedStatus').resolves({
        phase: 'Ready',
        observedGeneration: 1
      })
      $sandbox.stub(FogPlatformReconcileTaskManager, 'getEntity').returns({
        findOne: $sandbox.stub().resolves(null)
      })
      $sandbox.stub(RouterManager, 'findOne').resolves(null)
      $sandbox.stub(NatsInstanceManager, 'findByFog').resolves(null)

      const shouldEnqueue = await FogPlatformSweepJob.shouldEnqueueFogSweep('fog-1', transaction)

      expect(shouldEnqueue).to.equal(true)
    })

    it('detects runtime mode drift against spec', async () => {
      $sandbox.stub(FogPlatformSpecManager, 'getParsedSpec').resolves({
        generation: 2,
        spec: { routerMode: 'interior', natsMode: 'server' }
      })
      $sandbox.stub(FogPlatformStatusManager, 'getParsedStatus').resolves({
        phase: 'Ready',
        observedGeneration: 2
      })
      $sandbox.stub(FogPlatformReconcileTaskManager, 'getEntity').returns({
        findOne: $sandbox.stub().resolves(null)
      })
      $sandbox.stub(RouterManager, 'findOne').resolves({ id: 7, isEdge: true })
      $sandbox.stub(NatsInstanceManager, 'findByFog').resolves({ id: 8, isLeaf: false })

      const shouldEnqueue = await FogPlatformSweepJob.shouldEnqueueFogSweep('fog-1', transaction)

      expect(shouldEnqueue).to.equal(true)
    })
  })

  describe('shouldEnqueueFogSweep() for a router that connects to itself', () => {
    beforeEach(() => {
      $sandbox.stub(FogPlatformSpecManager, 'getParsedSpec').resolves({
        fogUuid: 'fog-1', generation: 1, spec: { routerMode: 'interior', natsMode: 'none' }
      })
      $sandbox.stub(FogPlatformStatusManager, 'getParsedStatus').resolves({ phase: 'Ready', observedGeneration: 1 })
      $sandbox.stub(FogPlatformReconcileTaskManager, 'getEntity').returns({ findOne: $sandbox.stub().resolves(null) })
      $sandbox.stub(RouterManager, 'findOne').resolves({ id: 7, isEdge: false })
      $sandbox.stub(NatsInstanceManager, 'findByFog').resolves(null)
      $sandbox.stub(FogManager, 'findOneWithTags').resolves({ uuid: 'fog-1', tags: [] })
      $sandbox.stub(MicroservicesService, 'hasMissingNatsCaForFog').resolves(false)
      $sandbox.stub(RouterConnectionManager, 'findOne').resolves(null)
    })

    it('reconciles the agent until the connection is gone', async () => {
      RouterConnectionManager.findOne.withArgs({ sourceRouter: 7, destRouter: 7 }, transaction).resolves({ id: 1 })
      expect(await FogPlatformSweepJob.shouldEnqueueFogSweep('fog-1', transaction)).to.equal(true)

      RouterConnectionManager.findOne.withArgs({ sourceRouter: 7, destRouter: 7 }, transaction).resolves(null)
      expect(await FogPlatformSweepJob.shouldEnqueueFogSweep('fog-1', transaction)).to.equal(false)
    })
  })

  describe('shouldEnqueueFogSweep() for a router with the old address of the local listener', () => {
    const configWith = (host) => ({ listeners: { 'fog-1-amqp': { name: 'fog-1-amqp', host, port: 5672 } } })

    beforeEach(() => {
      $sandbox.stub(FogPlatformSpecManager, 'getParsedSpec').resolves({
        fogUuid: 'fog-1', generation: 1, spec: { routerMode: 'edge', natsMode: 'none' }
      })
      $sandbox.stub(FogPlatformStatusManager, 'getParsedStatus').resolves({ phase: 'Ready', observedGeneration: 1 })
      $sandbox.stub(FogPlatformReconcileTaskManager, 'getEntity').returns({ findOne: $sandbox.stub().resolves(null) })
      $sandbox.stub(RouterManager, 'findOne').resolves({ id: 7, iofogUuid: 'fog-1', isEdge: true })
      $sandbox.stub(RouterConnectionManager, 'findOne').resolves(null)
      $sandbox.stub(NatsInstanceManager, 'findByFog').resolves(null)
      $sandbox.stub(FogManager, 'findOneWithTags').resolves({ uuid: 'fog-1', tags: [] })
      $sandbox.stub(MicroservicesService, 'hasMissingNatsCaForFog').resolves(false)
      $sandbox.stub(IofogService, '_getRouterMicroserviceConfig')
    })

    it('reconciles the agent until the current address is stored', async () => {
      IofogService._getRouterMicroserviceConfig.resolves(configWith('0.0.0.0'))
      expect(await FogPlatformSweepJob.shouldEnqueueFogSweep('fog-1', transaction)).to.equal(true)

      IofogService._getRouterMicroserviceConfig.resolves(configWith('127.0.0.1'))
      expect(await FogPlatformSweepJob.shouldEnqueueFogSweep('fog-1', transaction)).to.equal(false)
    })

    it('leaves an agent alone when its router has no stored config', async () => {
      IofogService._getRouterMicroserviceConfig.rejects(new Error('Router microservice not found'))
      expect(await FogPlatformSweepJob.shouldEnqueueFogSweep('fog-1', transaction)).to.equal(false)
    })
  })

  describe('shouldEnqueueServiceSweep()', () => {
    context('when an agent was set up before TLS on the NATS client port', () => {
      const spec = { routerMode: 'none', natsMode: 'leaf', host: '10.0.0.5' }

      beforeEach(() => {
        $sandbox.stub(FogPlatformSpecManager, 'getParsedSpec').resolves({ fogUuid: 'fog-1', generation: 1, spec })
        $sandbox.stub(FogPlatformStatusManager, 'getParsedStatus').resolves({ phase: 'Ready', observedGeneration: 1 })
        $sandbox.stub(FogPlatformReconcileTaskManager, 'getEntity').returns({ findOne: $sandbox.stub().resolves(null) })
        $sandbox.stub(RouterManager, 'findOne').resolves(null)
        $sandbox.stub(NatsInstanceManager, 'findByFog').resolves({ id: 1, isLeaf: true })
        $sandbox.stub(FogManager, 'findOne').resolves({ uuid: 'fog-1', name: 'edge-1', host: '10.0.0.5' })
        $sandbox.stub(CertificateManager, 'findCertificateByName')
        $sandbox.stub(MicroservicesService, 'hasMissingNatsCaForFog').resolves(false)
      })

      it('detects a certificate without the hosts of local clients', async () => {
        CertificateManager.findCertificateByName.resolves({ hosts: '10.0.0.5,nats.default.svc.bridge.local' })
        expect(await FogPlatformSweepJob.shouldEnqueueFogSweep('fog-1', transaction)).to.equal(true)
      })

      it('detects a microservice without the CA, and nothing once both are current', async () => {
        CertificateManager.findCertificateByName.resolves({ hosts: '10.0.0.5,nats.default.svc.bridge.local,localhost,127.0.0.1' })
        expect(await FogPlatformSweepJob.shouldEnqueueFogSweep('fog-1', transaction)).to.equal(false)
        MicroservicesService.hasMissingNatsCaForFog.resolves(true)
        expect(await FogPlatformSweepJob.shouldEnqueueFogSweep('fog-1', transaction)).to.equal(true)
      })
    })

    it('detects hub drift for ready services', async () => {
      const service = {
        name: 'api-gateway',
        provisioningStatus: 'ready'
      }

      $sandbox.stub(ServicesService, 'checkKubernetesEnvironment').resolves(true)
      $sandbox.stub(K8sClient, 'getConfigMap').resolves({
        data: {
          'skrouterd.json': JSON.stringify([])
        }
      })
      $sandbox.stub(ServicePlatformReconcileTaskManager, 'getEntity').returns({
        findOne: $sandbox.stub().resolves(null)
      })

      const shouldEnqueue = await FogPlatformSweepJob.shouldEnqueueServiceSweep(service, transaction)

      expect(shouldEnqueue).to.equal(true)
    })

    it('detects a missing connector of an external service on the default router', () => {
      const service = { name: 'api', type: 'external', provisioningStatus: 'ready' }
      const tcpListeners = { 'api-listener': {} }
      const drift = (service, tcpConnectors) => FogPlatformSweepJob.hasNonK8sServiceHubDrift(service, {
        bridges: { tcpListeners, tcpConnectors }
      })

      expect(drift(service, {})).to.equal(true)
      expect(drift(service, { 'api-connector': {} })).to.equal(false)
      expect(drift({ ...service, type: 'microservice' }, {})).to.equal(false)
    })
  })
})
