const { expect } = require('chai')
const sinon = require('sinon')

const ioFogManager = require('../../../src/data/managers/iofog-manager')
const ioFogService = require('../../../src/services/iofog-service')
const RouterManager = require('../../../src/data/managers/router-manager')
const RouterConnectionManager = require('../../../src/data/managers/router-connection-manager')
const CatalogService = require('../../../src/services/catalog-service')
const RouterService = require('../../../src/services/router-service')
const NatsService = require('../../../src/services/nats-service')
const NatsInstanceManager = require('../../../src/data/managers/nats-instance-manager')
const NatsConnectionManager = require('../../../src/data/managers/nats-connection-manager')
const AppHelper = require('../../../src/helpers/app-helper')
const Validator = require('../../../src/schemas')
const ChangeTrackingService = require('../../../src/services/change-tracking-service')
const MicroserviceManager = require('../../../src/data/managers/microservice-manager')
const MicroserviceService = require('../../../src/services/microservices-service')
const ApplicationManager = require('../../../src/data/managers/application-manager')
const SecretManager = require('../../../src/data/managers/secret-manager')
const FogPublicKeyManager = require('../../../src/data/managers/iofog-public-key-manager')
const TagsManager = require('../../../src/data/managers/tags-manager')
const ioFogProvisionKeyManager = require('../../../src/data/managers/iofog-provision-key-manager')
const ioFogVersionCommandManager = require('../../../src/data/managers/iofog-version-command-manager')
const Errors = require('../../../src/helpers/errors')
const config = require('../../../src/config')
const FogPlatformSpecManager = require('../../../src/data/managers/fog-platform-spec-manager')
const FogPlatformStatusManager = require('../../../src/data/managers/fog-platform-status-manager')
const ReconcileOutboxManager = require('../../../src/data/managers/reconcile-outbox-manager')

const isCLI = false
const transaction = {}

function buildFogModel (fields = {}) {
  const fog = {
    tags: [],
    name: 'test-fog',
    uuid: 'testUuid',
    archId: 1,
    host: '1.2.3.4',
    isSystem: false,
    routerId: null,
    ...fields
  }
  fog.getRouter = fields.getRouter || (() => Promise.resolve(null))
  fog.getNats = fields.getNats || (() => Promise.resolve(null))
  fog.getVolumeMounts = fields.getVolumeMounts || (() => Promise.resolve([]))
  fog.setTags = fields.setTags || sinon.stub().resolves()
  fog.toJSON = function toJSON () {
    const { getRouter, getNats, getVolumeMounts, setTags, toJSON, ...json } = this
    return json
  }
  return fog
}

function stubFogReadDeps (sandbox) {
  sandbox.stub(NatsInstanceManager, 'findOne').resolves(null)
  sandbox.stub(NatsConnectionManager, 'findAllWithNats').resolves([])
  sandbox.stub(RouterConnectionManager, 'findAllWithRouters').resolves([])
  sandbox.stub(FogPlatformSpecManager, 'getParsedSpec').resolves(null)
  sandbox.stub(FogPlatformStatusManager, 'getParsedStatus').resolves(null)
  const routerFind = sandbox.stub(RouterManager, 'findOne').resolves(null)
  routerFind.withArgs({ isDefault: true }).resolves({
    id: 99,
    isDefault: true,
    iofogUuid: 'default-router'
  })
}

function stubCreateFogDeps (sandbox, { uuid = 'testUuid', existingFogs = [{ uuid: 'existing' }] } = {}) {
  delete process.env.CONTROL_PLANE
  sandbox.stub(Validator, 'validate').resolves(true)
  sandbox.stub(AppHelper, 'generateUUID').returns(uuid)
  sandbox.stub(AppHelper, 'deleteUndefinedFields').callsFake((value) => value)
  sandbox.stub(ioFogManager, 'findAll').resolves(existingFogs)
  sandbox.stub(ioFogManager, 'findOne').resolves(null)
  sandbox.stub(ioFogManager, 'create').callsFake((data) => Promise.resolve(buildFogModel({ ...data, uuid })))
  sandbox.stub(ioFogManager, 'update').resolves()
  sandbox.stub(RouterManager, 'findOne').resolves({ id: 1, isDefault: true })
  sandbox.stub(RouterService, 'validateAndReturnUpstreamRouters').resolves([])
  sandbox.stub(RouterService, 'createRouterForFog').resolves()
  sandbox.stub(RouterService, 'getNetworkRouter').resolves({ id: 2, host: 'localhost', messagingPort: 5671 })
  sandbox.stub(NatsService, 'ensureNatsForFog').resolves()
  sandbox.stub(ChangeTrackingService, 'create').resolves()
  sandbox.stub(ChangeTrackingService, 'update').resolves()
  sandbox.stub(TagsManager, 'findOne').resolves(null)
  sandbox.stub(TagsManager, 'create').callsFake(({ value }) => Promise.resolve({ value }))
  sandbox.stub(ioFogService, '_handleRouterCertificates').resolves()
  sandbox.stub(FogPlatformSpecManager, 'upsertSpec').resolves({ fogUuid: uuid, generation: 1 })
  sandbox.stub(FogPlatformStatusManager, 'ensurePending').resolves()
  sandbox.stub(ReconcileOutboxManager, 'enqueueFogPlatform').resolves()
}

function stubUpdateFogDeps (sandbox, oldFog) {
  delete process.env.CONTROL_PLANE
  sandbox.stub(Validator, 'validate').resolves(true)
  sandbox.stub(AppHelper, 'deleteUndefinedFields').callsFake((value) => value)
  sandbox.stub(ioFogManager, 'findOne').resolves(oldFog)
  sandbox.stub(ioFogManager, 'update').resolves()
  sandbox.stub(RouterConnectionManager, 'findAllWithRouters').resolves([])
  sandbox.stub(RouterManager, 'findOne').resolves({ id: 1, isDefault: true })
  sandbox.stub(RouterService, 'validateAndReturnUpstreamRouters').resolves([])
  sandbox.stub(RouterService, 'createRouterForFog').resolves()
  sandbox.stub(RouterService, 'updateRouter').resolves()
  sandbox.stub(RouterService, 'getNetworkRouter').resolves({ id: 2, host: 'localhost' })
  sandbox.stub(NatsService, 'ensureNatsForFog').resolves()
  sandbox.stub(NatsService, 'cleanupNatsForFog').resolves()
  sandbox.stub(ChangeTrackingService, 'update').resolves()
  sandbox.stub(TagsManager, 'findOne').resolves(null)
  sandbox.stub(TagsManager, 'create').callsFake(({ value }) => Promise.resolve({ value }))
  sandbox.stub(ioFogService, '_handleRouterCertificates').resolves()
  sandbox.stub(FogPlatformSpecManager, 'getParsedSpec').resolves(null)
  sandbox.stub(FogPlatformSpecManager, 'upsertSpec').resolves({ fogUuid: oldFog.uuid, generation: 2 })
  sandbox.stub(FogPlatformStatusManager, 'lockAndCheckDeleting').resolves(false)
  sandbox.stub(FogPlatformStatusManager, 'ensurePending').resolves()
  sandbox.stub(ReconcileOutboxManager, 'enqueueFogPlatform').resolves()
  sandbox.stub(NatsInstanceManager, 'findByFog').resolves(null)
  sandbox.stub(NatsConnectionManager, 'findAllWithNats').resolves([])
}

describe('ioFog Service', () => {
  def('subject', () => ioFogService)
  def('sandbox', () => sinon.createSandbox())

  afterEach(() => {
    delete process.env.CONTROL_PLANE
    $sandbox.restore()
  })

  describe('.createFogEndPoint()', () => {
    const uuid = 'testUuid'
    const fogData = {
      name: 'testName',
      host: '1.2.3.4',
      archId: 1,
      containerEngineUrl: 'unix:///var/run/docker.sock',
      pruningFrequency: 10,
      availableDiskThreshold: 20,
      logLevel: 'INFO',
      routerMode: 'edge'
    }

    def('subject', () => $subject.createFogEndPoint(fogData, isCLI, transaction))

    beforeEach(() => {
      stubCreateFogDeps($sandbox, { uuid })
    })

    it('validates input', async () => {
      await $subject
      expect(Validator.validate).to.have.been.calledWith(fogData, Validator.schemas.iofogCreate)
    })

    it('creates the fog and returns uuid immediately', async () => {
      const result = await $subject
      expect(result).to.eql({ uuid })
      expect(ioFogManager.create).to.have.been.calledOnce
      const createPayload = ioFogManager.create.firstCall.args[0]
      expect(createPayload).to.include({
        name: fogData.name,
        containerEngineUrl: fogData.containerEngineUrl,
        pruningFrequency: fogData.pruningFrequency
      })
    })

    it('upserts platform spec, status, and enqueues reconcile task', async () => {
      await $subject
      expect(FogPlatformSpecManager.upsertSpec).to.have.been.calledOnce
      expect(FogPlatformSpecManager.upsertSpec.firstCall.args[0]).to.equal(uuid)
      expect(FogPlatformSpecManager.upsertSpec.firstCall.args[1]).to.include({
        routerMode: 'edge',
        natsMode: 'leaf'
      })
      expect(FogPlatformStatusManager.ensurePending).to.have.been.calledWith(uuid, transaction)
      expect(ReconcileOutboxManager.enqueueFogPlatform).to.have.been.calledWith({
        fogUuid: uuid,
        reason: 'spec-changed',
        specGeneration: 1
      }, transaction)
    })

    it('does not run platform orchestration on the synchronous path', async () => {
      await $subject
      expect(RouterService.createRouterForFog).to.not.have.been.called
      expect(NatsService.ensureNatsForFog).to.not.have.been.called
    })

    context('when validation fails', () => {
      const validationError = new Error('validation failed')

      beforeEach(() => {
        Validator.validate.restore()
        $sandbox.stub(Validator, 'validate').rejects(validationError)
      })

      it('rejects', () => expect($subject).to.be.rejectedWith(validationError))
    })

    context('when name already exists', () => {
      beforeEach(() => {
        ioFogManager.findOne.withArgs({ name: fogData.name }).resolves({ uuid: 'other' })
      })

      it('rejects with ValidationError', () => expect($subject).to.be.rejectedWith(Errors.ValidationError))
    })

    context('when routerMode is none', () => {
      beforeEach(() => {
        fogData.routerMode = 'none'
        fogData.networkRouter = 'default-router'
      })

      afterEach(() => {
        fogData.routerMode = 'edge'
        delete fogData.networkRouter
      })

      it('resolves network router and stores routerId', async () => {
        await $subject
        expect(RouterService.getNetworkRouter).to.have.been.calledWith('default-router')
        const createPayload = ioFogManager.create.firstCall.args[0]
        expect(createPayload.routerId).to.equal(2)
      })

      context('when network router is missing', () => {
        beforeEach(() => {
          RouterService.getNetworkRouter.resolves(null)
        })

        it('rejects with NotFoundError', () => expect($subject).to.be.rejectedWith(Errors.NotFoundError))
      })
    })

    context('when the name belongs to a NATS hub pod', () => {
      const named = { ...fogData, name: 'nats-0' }

      afterEach(() => { delete process.env.CONTROL_PLANE })

      it('is refused on a Kubernetes control plane', async () => {
        process.env.CONTROL_PLANE = 'kubernetes'
        await expect(ioFogService.createFogEndPoint(named, isCLI, transaction)).to.be.rejectedWith(Errors.ValidationError, /nats-0/)
        expect(ioFogManager.create).to.not.have.been.called
      })

      it('is accepted on other control planes', async () => {
        process.env.CONTROL_PLANE = 'remote'
        await ioFogService.createFogEndPoint(named, isCLI, transaction)
        expect(ioFogManager.create).to.have.been.calledOnce
      })
    })

    context('when routerMode is edge', () => {
      it('validates upstream routers for router creation', async () => {
        await $subject
        expect(RouterService.validateAndReturnUpstreamRouters).to.have.been.called
      })
    })

    context('when a leaf names its upstreams', () => {
      beforeEach(() => {
        $sandbox.stub(NatsInstanceManager, 'findOne').resolves({ id: 1, isHub: true })
        $sandbox.stub(NatsService, '_validateAndReturnUpstreamNats').resolves([])
      })

      afterEach(() => {
        delete fogData.natsMode
        delete fogData.upstreamNatsServers
      })

      it('does not store the list when the new agent is a server', async () => {
        fogData.natsMode = 'server'
        fogData.upstreamNatsServers = ['default-nats-hub', 'edge-1']

        await ioFogService.createFogEndPoint(fogData, isCLI, transaction)

        expect(NatsService._validateAndReturnUpstreamNats).to.not.have.been.called
        const stored = FogPlatformSpecManager.upsertSpec.firstCall.args[1]
        expect(stored.natsMode).to.equal('server')
        expect(stored).to.not.have.property('upstreamNatsServers')
      })

      it('checks the list before the agent is created', async () => {
        fogData.natsMode = 'leaf'
        fogData.upstreamNatsServers = ['default-nats-hub', 'edge-b']

        await ioFogService.createFogEndPoint(fogData, isCLI, transaction)

        expect(NatsService._validateAndReturnUpstreamNats).to.have.been.calledOnce
        expect(NatsService._validateAndReturnUpstreamNats.firstCall.args[0]).to.eql(['default-nats-hub', 'edge-b'])
        expect(ioFogManager.create).to.have.been.calledOnce
      })

      it('rejects a mixed list before reconcile is enqueued', async () => {
        NatsService._validateAndReturnUpstreamNats.rejects(
          new Errors.ValidationError('Upstream NATS list cannot mix servers and leaves')
        )
        fogData.natsMode = 'leaf'
        fogData.upstreamNatsServers = ['default-nats-hub', 'factory']

        await expect(ioFogService.createFogEndPoint(fogData, isCLI, transaction))
          .to.be.rejectedWith(Errors.ValidationError, /mix servers and leaves/)
        expect(ioFogManager.create).to.not.have.been.called
        expect(ReconcileOutboxManager.enqueueFogPlatform).to.not.have.been.called
      })
    })
  })

  describe('.updateFogEndPoint()', () => {
    const uuid = 'testUuid'
    const router = {
      id: 1,
      isEdge: true,
      messagingPort: 5671,
      host: '1.2.3.4',
      iofogUuid: uuid
    }
    const oldFog = buildFogModel({
      uuid,
      name: 'immutable-name',
      host: '1.2.3.4',
      isSystem: false,
      getRouter: () => Promise.resolve(router)
    })
    const fogData = {
      uuid,
      location: 'updated-location',
      host: '5.6.7.8',
      archId: 1,
      containerEngineUrl: 'unix:///var/run/docker.sock',
      pruningFrequency: 90,
      routerMode: 'edge'
    }

    def('subject', () => $subject.updateFogEndPoint(fogData, isCLI, transaction))

    beforeEach(() => {
      stubUpdateFogDeps($sandbox, oldFog)
    })

    it('validates input', async () => {
      await $subject
      expect(Validator.validate).to.have.been.calledWith(fogData, Validator.schemas.iofogUpdate)
    })

    it('updates fog fields and returns uuid immediately', async () => {
      const result = await $subject
      expect(result).to.eql({ uuid })
      expect(ioFogManager.update).to.have.been.calledWith({ uuid }, sinon.match.has('location', 'updated-location'), transaction)
      expect(ChangeTrackingService.update).to.have.been.calledWith(uuid, ChangeTrackingService.events.config, transaction)
    })

    it('merges platform spec and enqueues reconcile task', async () => {
      await $subject
      expect(FogPlatformSpecManager.upsertSpec).to.have.been.calledOnce
      expect(FogPlatformStatusManager.ensurePending).to.have.been.calledWith(uuid, transaction)
      expect(ReconcileOutboxManager.enqueueFogPlatform).to.have.been.calledWith({
        fogUuid: uuid,
        reason: 'spec-changed',
        specGeneration: 2
      }, transaction)
    })

    context('when the request has GPS settings', () => {
      const exported = { latitude: 35.68123, longitude: 139.76712 }
      const device = '/dev/serial/by-id/usb-u-blox_AG_-_www.u-blox.com_u-blox_7_-_GPS_GNSS_Receiver-if00'
      const cases = {
        'keeps the position of the agent for an auto request with coordinates': {
          stored: 'auto', request: { gpsMode: 'auto', ...exported }, saved: { gpsMode: 'auto' }
        },
        'changes a manual agent to auto although the request has coordinates': {
          stored: 'manual', request: { gpsMode: 'auto', ...exported }, saved: { gpsMode: 'auto' }
        },
        'saves the device and the scan frequency': {
          stored: 'auto',
          request: { gpsMode: 'dynamic', gpsDevice: device, gpsScanFrequency: 10 },
          saved: { gpsMode: 'dynamic', gpsDevice: device, gpsScanFrequency: 10 }
        },
        'saves dynamic without a device': {
          stored: 'auto', request: { gpsMode: 'dynamic' }, saved: { gpsMode: 'dynamic' }
        },
        'saves the scan frequency 0 alone': {
          stored: 'dynamic', request: { gpsScanFrequency: 0 }, saved: { gpsScanFrequency: 0 }
        },
        'saves coordinates in manual mode': {
          stored: 'auto', request: { gpsMode: 'Manual', ...exported }, saved: { gpsMode: 'manual', ...exported }
        },
        'changes to manual for coordinates without a mode': {
          stored: 'auto', request: exported, saved: { gpsMode: 'manual', ...exported }
        },
        'saves manual without coordinates, which keeps the position': {
          stored: 'auto', request: { gpsMode: 'manual' }, saved: { gpsMode: 'manual' }
        },
        'saves coordinates in off mode': {
          stored: 'auto', request: { gpsMode: 'off', ...exported }, saved: { gpsMode: 'off', ...exported }
        },
        'ignores values that are not set': {
          stored: 'dynamic', request: { gpsMode: '', gpsDevice: '', gpsScanFrequency: null }, saved: {}
        }
      }
      for (const [name, { stored, request, saved }] of Object.entries(cases)) {
        it(name, async () => {
          ioFogManager.findOne.withArgs({ uuid }).resolves({ ...oldFog, gpsMode: stored })
          await ioFogService.updateFogEndPoint({ uuid, ...request }, isCLI, transaction)
          const update = ioFogManager.update.firstCall.args[1]
          const gpsFields = ['latitude', 'longitude', 'gpsMode', 'gpsDevice', 'gpsScanFrequency']
          const actual = Object.fromEntries(Object.entries(update).filter(([key, value]) => gpsFields.includes(key) && value !== undefined))
          expect(actual).to.deep.equal(saved)
        })
      }

      it('refuses an unknown mode', async () => {
        await expect(ioFogService.updateFogEndPoint({ uuid, gpsMode: 'satellite' }, isCLI, transaction))
          .to.be.rejectedWith(Errors.ValidationError, /Invalid GPS mode 'satellite'/)
        expect(ioFogManager.update).to.not.have.been.called
      })

      it('accepts null in the schema and refuses a negative scan frequency', async () => {
        Validator.validate.restore()
        await Validator.validate({ uuid, gpsMode: null, gpsDevice: null, gpsScanFrequency: null }, Validator.schemas.iofogUpdate)
        await expect(Validator.validate({ uuid, gpsScanFrequency: -1 }, Validator.schemas.iofogUpdate))
          .to.be.rejectedWith(Errors.ValidationError)
      })
    })

    it('refuses a change while the agent is being deleted', async () => {
      FogPlatformStatusManager.lockAndCheckDeleting.resolves(true)
      await expect(ioFogService.updateFogEndPoint(fogData, isCLI, transaction))
        .to.be.rejectedWith(Errors.ConflictError, /'immutable-name' is being deleted/)
      expect(ioFogManager.update).to.not.have.been.called
      expect(ReconcileOutboxManager.enqueueFogPlatform).to.not.have.been.called
    })

    it('answers not found when the agent is gone', async () => {
      ioFogManager.findOne.resolves(null)
      await expect(ioFogService.updateFogEndPoint(fogData, isCLI, transaction))
        .to.be.rejectedWith(Errors.NotFoundError)
    })

    it('does not run platform orchestration on the synchronous path', async () => {
      await $subject
      expect(RouterService.createRouterForFog).to.not.have.been.called
      expect(RouterService.updateRouter).to.not.have.been.called
      expect(NatsService.ensureNatsForFog).to.not.have.been.called
    })

    it('rejects rename attempts', () => {
      const renamed = { ...fogData, name: 'new-name' }
      return expect(ioFogService.updateFogEndPoint(renamed, isCLI, transaction))
        .to.be.rejectedWith('Agent Resource Name is immutable')
    })

    context('when an existing agent has the name of a NATS hub pod', () => {
      const data = { ...fogData, natsMode: 'server' }

      beforeEach(() => {
        process.env.CONTROL_PLANE = 'kubernetes'
        ioFogManager.findOne.withArgs({ uuid }).resolves({ ...oldFog, name: 'nats-1' })
      })

      afterEach(() => { delete process.env.CONTROL_PLANE })

      it('refuses the change to a server', () => {
        return expect(ioFogService.updateFogEndPoint(data, isCLI, transaction)).to.be.rejectedWith(Errors.ValidationError, /nats-1/)
      })

      it('still accepts updates when it already is a server', async () => {
        FogPlatformSpecManager.getParsedSpec.resolves({ spec: { natsMode: 'server' } })
        await ioFogService.updateFogEndPoint(data, isCLI, transaction)
        expect(ioFogManager.update).to.have.been.calledOnce
      })
    })

    context('when a leaf submits upstream NATS servers', () => {
      const leaf = { id: 20, isLeaf: true, iofogUuid: uuid }

      beforeEach(() => {
        NatsInstanceManager.findByFog.resolves(leaf)
        $sandbox.stub(NatsInstanceManager, 'findOne').resolves({ id: 1, isHub: true, isLeaf: false })
        $sandbox.stub(NatsService, '_validateAndReturnUpstreamNats').resolves([leaf])
      })

      it('checks the list before the spec is stored', async () => {
        const data = { ...fogData, natsMode: 'leaf', upstreamNatsServers: ['default-nats-hub', 'edge-b'] }

        await ioFogService.updateFogEndPoint(data, isCLI, transaction)

        expect(NatsService._validateAndReturnUpstreamNats).to.have.been.calledOnce
        const args = NatsService._validateAndReturnUpstreamNats.firstCall.args
        expect(args[0]).to.eql(['default-nats-hub', 'edge-b'])
        expect(args[1]).to.equal(false)
        expect(args[4]).to.equal(leaf)
        expect(FogPlatformSpecManager.upsertSpec).to.have.been.calledOnce
      })

      it('rejects a mixed list before reconcile is enqueued', async () => {
        NatsService._validateAndReturnUpstreamNats.rejects(
          new Errors.ValidationError('Upstream NATS list cannot mix servers and leaves')
        )
        const data = { ...fogData, natsMode: 'leaf', upstreamNatsServers: ['default-nats-hub', 'factory'] }

        await expect(ioFogService.updateFogEndPoint(data, isCLI, transaction))
          .to.be.rejectedWith(Errors.ValidationError, /mix servers and leaves/)
        expect(ioFogManager.update).to.not.have.been.called
        expect(FogPlatformSpecManager.upsertSpec).to.not.have.been.called
        expect(ReconcileOutboxManager.enqueueFogPlatform).to.not.have.been.called
      })

      it('keeps an omitted list without checking it', async () => {
        const data = { ...fogData, natsMode: 'leaf' }

        await ioFogService.updateFogEndPoint(data, isCLI, transaction)

        expect(NatsService._validateAndReturnUpstreamNats).to.not.have.been.called
        expect(FogPlatformSpecManager.upsertSpec).to.have.been.calledOnce
      })
    })

    context('when a server submits a leaf name', () => {
      beforeEach(() => {
        $sandbox.stub(NatsService, '_validateAndReturnUpstreamNats').resolves([])
      })

      it('stores the spec without checking the list', async () => {
        const data = { ...fogData, natsMode: 'server', upstreamNatsServers: ['default-nats-hub', 'edge-1'] }

        await ioFogService.updateFogEndPoint(data, isCLI, transaction)

        expect(NatsService._validateAndReturnUpstreamNats).to.not.have.been.called
        const stored = FogPlatformSpecManager.upsertSpec.firstCall.args[1]
        expect(stored.natsMode).to.equal('server')
        expect(stored).to.not.have.property('upstreamNatsServers')
        expect(ReconcileOutboxManager.enqueueFogPlatform).to.have.been.calledOnce
      })

      it('removes a previously stored server list when the update omits the field', async () => {
        FogPlatformSpecManager.getParsedSpec.resolves({
          fogUuid: uuid,
          generation: 1,
          spec: {
            natsMode: 'server',
            upstreamNatsServers: ['default-nats-hub', 'edge-1']
          }
        })

        await ioFogService.updateFogEndPoint({ ...fogData, natsMode: 'server' }, isCLI, transaction)

        const stored = FogPlatformSpecManager.upsertSpec.firstCall.args[1]
        expect(stored).to.not.have.property('upstreamNatsServers')
      })
    })

    context('when upstream endpoint changes', () => {
      beforeEach(() => {
        RouterManager.findOne.callsFake((query) => {
          if (query && query.iofogUuid === uuid) {
            return Promise.resolve({ id: 10, iofogUuid: uuid, messagingPort: 5671, host: '1.2.3.4' })
          }
          return Promise.resolve({ id: 1, isDefault: true })
        })
        RouterConnectionManager.findAllWithRouters.callsFake((query) => {
          if (query && query.destRouter === 10) {
            return Promise.resolve([{ source: { iofogUuid: 'edge-downstream' } }])
          }
          return Promise.resolve([])
        })
        NatsInstanceManager.findByFog.resolves({ id: 20, iofogUuid: uuid, serverPort: 4222 })
        NatsConnectionManager.findAllWithNats.resolves([])
        FogPlatformSpecManager.getParsedSpec.resolves({
          fogUuid: uuid,
          generation: 1,
          spec: {
            routerMode: 'edge',
            natsMode: 'leaf',
            host: '1.2.3.4',
            messagingPort: 5671
          }
        })
      })

      it('does not enqueue downstream platform reconcile on PATCH', async () => {
        await $subject

        expect(ReconcileOutboxManager.enqueueFogPlatform).to.not.have.been.calledWith({
          fogUuid: 'edge-downstream',
          reason: 'spec-changed'
        }, transaction)
      })
    })

    context('when fog is not found', () => {
      beforeEach(() => {
        ioFogManager.findOne.resolves(null)
      })

      it('rejects with NotFoundError', () => expect($subject).to.be.rejectedWith(Errors.NotFoundError))
    })

    context('when validation fails', () => {
      const validationError = new Error('validation failed')

      beforeEach(() => {
        Validator.validate.restore()
        $sandbox.stub(Validator, 'validate').rejects(validationError)
      })

      it('rejects', () => expect($subject).to.be.rejectedWith(validationError))
    })

    context('when system fog is redeployed with full platform config', () => {
      const systemFog = buildFogModel({
        uuid,
        name: 'controlplane',
        host: '10.0.0.1',
        isSystem: true,
        getRouter: () => Promise.resolve({
          id: 1,
          isEdge: false,
          messagingPort: 5671,
          interRouterPort: 55671,
          edgeRouterPort: 45671,
          host: '10.0.0.1',
          iofogUuid: uuid
        }),
        getNats: () => Promise.resolve({ isLeaf: false })
      })

      beforeEach(() => {
        ioFogManager.findOne.resolves(systemFog)
        FogPlatformSpecManager.getParsedSpec.resolves({
          fogUuid: uuid,
          generation: 1,
          spec: {
            routerMode: 'interior',
            natsMode: 'server',
            host: '10.0.0.1'
          }
        })
      })

      it('accepts potctl redeploy PATCH without Invalid NATS mode undefined', async () => {
        const redeployData = {
          uuid,
          isSystem: true,
          natsMode: 'server',
          routerMode: 'interior',
          host: '10.0.0.1',
          interRouterPort: 55671,
          edgeRouterPort: 45671
        }
        const result = await ioFogService.updateFogEndPoint(redeployData, isCLI, transaction)
        expect(result).to.eql({ uuid })
      })
    })

    context('when PATCH only updates networkInterface', () => {
      beforeEach(() => {
        FogPlatformSpecManager.getParsedSpec.resolves({
          fogUuid: uuid,
          generation: 3,
          spec: {
            routerMode: 'edge',
            natsMode: 'leaf',
            host: '1.2.3.4'
          }
        })
      })

      it('preserves platform modes in merged spec', async () => {
        await ioFogService.updateFogEndPoint({ uuid, networkInterface: 'eth1' }, isCLI, transaction)
        const mergedSpec = FogPlatformSpecManager.upsertSpec.firstCall.args[1]
        expect(mergedSpec.routerMode).to.equal('edge')
        expect(mergedSpec.natsMode).to.equal('leaf')
        expect(mergedSpec.host).to.equal('1.2.3.4')
      })
    })
  })

  describe('.deleteFogEndPoint()', () => {
    const uuid = 'testUuid'
    const fogData = { uuid }
    const fog = buildFogModel({ uuid, name: 'test-fog' })

    def('subject', () => $subject.deleteFogEndPoint(fogData, isCLI, transaction))

    beforeEach(() => {
      $sandbox.stub(Validator, 'validate').resolves(true)
      $sandbox.stub(ioFogManager, 'findOne').resolves(fog)
      $sandbox.stub(ioFogManager, 'delete').resolves()
      $sandbox.stub(NatsService, 'cleanupNatsForFog').resolves()
      $sandbox.stub(FogPlatformStatusManager, 'setPhase').resolves()
      $sandbox.stub(ReconcileOutboxManager, 'enqueueFogPlatform').resolves()
    })

    it('marks fog deleting and enqueues async teardown', async () => {
      const result = await $subject
      expect(Validator.validate).to.have.been.calledWith(fogData, Validator.schemas.iofogDelete)
      expect(result).to.eql({ uuid })
      expect(FogPlatformStatusManager.setPhase).to.have.been.calledWith(uuid, 'Deleting', {}, transaction)
      expect(ReconcileOutboxManager.enqueueFogPlatform).to.have.been.calledWith({
        fogUuid: uuid,
        reason: 'delete'
      }, transaction)
      expect(ioFogManager.delete).to.not.have.been.called
      expect(NatsService.cleanupNatsForFog).to.not.have.been.called
    })

    context('when fog is missing', () => {
      beforeEach(() => {
        ioFogManager.findOne.resolves(null)
      })

      it('rejects with NotFoundError', () => expect($subject).to.be.rejectedWith(Errors.NotFoundError))
    })
  })

  describe('.reconcileFogEndpoint()', () => {
    const uuid = 'testUuid'
    const fogData = { uuid }
    const fog = buildFogModel({ uuid, name: 'test-fog' })

    def('subject', () => $subject.reconcileFogEndpoint(fogData, transaction))

    beforeEach(() => {
      $sandbox.stub(ioFogManager, 'findOne').resolves(fog)
      $sandbox.stub(FogPlatformStatusManager, 'getParsedStatus').resolves({
        phase: 'Failed',
        lastError: 'router create failed'
      })
      $sandbox.stub(FogPlatformStatusManager, 'setPhase').resolves()
      $sandbox.stub(FogPlatformSpecManager, 'getParsedSpec').resolves({
        generation: 4,
        spec: { routerMode: 'edge', natsMode: 'leaf' }
      })
      $sandbox.stub(ReconcileOutboxManager, 'enqueueFogPlatform').resolves()
    })

    it('resets failed platform status and enqueues manual retry', async () => {
      const result = await $subject

      expect(FogPlatformStatusManager.setPhase).to.have.been.calledWith(
        uuid,
        'Pending',
        { lastError: null },
        transaction
      )
      expect(ReconcileOutboxManager.enqueueFogPlatform).to.have.been.calledWith({
        fogUuid: uuid,
        reason: 'manual-retry',
        specGeneration: 4
      }, transaction)
      expect(result).to.eql({ uuid })
    })

    context('when fog is missing', () => {
      beforeEach(() => {
        ioFogManager.findOne.resolves(null)
      })

      it('rejects with NotFoundError', () => expect($subject).to.be.rejectedWith(Errors.NotFoundError))
    })
  })

  describe('.getFog()', () => {
    const uuid = 'testUuid'
    const fogData = { uuid }
    const baseFog = buildFogModel({
      uuid,
      name: 'testName',
      location: 'testLocation',
      containerEngineUrl: 'testContainerEngineUrl',
      archId: 1,
      routerMode: 'none'
    })

    def('subject', () => $subject.getFog(fogData, isCLI, transaction))

    beforeEach(() => {
      stubFogReadDeps($sandbox)
      $sandbox.stub(Validator, 'validate').resolves(true)
      $sandbox.stub(ioFogManager, 'findOneWithTags').resolves(baseFog)
    })

    it('validates and returns enriched fog data', async () => {
      const result = await $subject
      expect(Validator.validate).to.have.been.calledWith(fogData, Validator.schemas.iofogGet)
      expect(result.uuid).to.equal(uuid)
      expect(result.name).to.equal('testName')
      expect(result.routerMode).to.equal('none')
      expect(result.natsMode).to.equal('none')
      expect(result.tags).to.eql([])
      expect(result.volumeMounts).to.eql([])
      expect(result).to.have.property('platformStatus', null)
    })

    context('when knowledge status is stored as a JSON string', () => {
      const knowledgeStatusJson = JSON.stringify([{ name: 'product-docs', source: 'managed' }])

      beforeEach(() => {
        ioFogManager.findOneWithTags.resolves(buildFogModel({
          uuid,
          name: 'testName',
          knowledgeStatus: knowledgeStatusJson,
          activeKnowledge: 1,
          knowledgeLastUpdate: 1710000000000
        }))
      })

      it('returns knowledgeStatus as the stored JSON string on user GET', async () => {
        const result = await $subject
        expect(result.knowledgeStatus).to.equal(knowledgeStatusJson)
        expect(JSON.parse(result.knowledgeStatus)).to.eql([{ name: 'product-docs', source: 'managed' }])
        expect(result.activeKnowledge).to.equal(1)
        expect(result.knowledgeLastUpdate).to.equal(1710000000000)
      })
    })

    context('when the status list is longer than the managed count', () => {
      const knowledgeStatusJson = JSON.stringify([
        { name: 'product-docs', source: 'managed', uuid: '3f2c1111-2222-3333-4444-555566667777' },
        { name: 'local-notes', source: 'local' }
      ])

      beforeEach(() => {
        ioFogManager.findOneWithTags.resolves(buildFogModel({
          uuid,
          name: 'testName',
          knowledgeStatus: knowledgeStatusJson,
          activeKnowledge: 1,
          knowledgeLastUpdate: 1710000000000
        }))
      })

      it('keeps activeKnowledge as the managed count', async () => {
        const result = await $subject
        const rows = JSON.parse(result.knowledgeStatus)
        expect(result.knowledgeStatus).to.equal(knowledgeStatusJson)
        expect(rows).to.have.length(2)
        expect(result.activeKnowledge).to.equal(1)
        expect(result.activeKnowledge).to.not.equal(rows.length)
        expect(rows[1]).to.not.have.property('uuid')
      })
    })

    context('when platform status exists', () => {
      const lastTransitionAt = new Date('2026-06-24T12:00:00.000Z')

      beforeEach(() => {
        FogPlatformSpecManager.getParsedSpec.resolves({
          fogUuid: uuid,
          generation: 3,
          spec: { routerMode: 'edge', natsMode: 'leaf' }
        })
        FogPlatformStatusManager.getParsedStatus.resolves({
          fogUuid: uuid,
          observedGeneration: 2,
          phase: 'Pending',
          lastError: null,
          lastTransitionAt,
          conditions: [{ type: 'RouterReady', status: 'False', reason: 'ReconcileComplete' }]
        })
      })

      it('includes platformStatus on GET single fog', async () => {
        const result = await $subject
        expect(result.platformStatus).to.eql({
          generation: 3,
          observedGeneration: 2,
          phase: 'Pending',
          lastError: null,
          lastTransitionAt,
          conditions: [{ type: 'RouterReady', status: 'False', reason: 'ReconcileComplete' }]
        })
      })
    })

    context('when runtime rows are missing but spec has desired modes', () => {
      beforeEach(() => {
        FogPlatformSpecManager.getParsedSpec.resolves({
          fogUuid: uuid,
          generation: 1,
          spec: {
            routerMode: 'interior',
            natsMode: 'server',
            messagingPort: 5671,
            interRouterPort: 55671,
            edgeRouterPort: 45671,
            natsServerPort: 4222,
            natsClusterPort: 6222,
            natsMqttPort: 1883,
            natsHttpPort: 8222,
            upstreamRouters: ['upstream-router'],
            upstreamNatsServers: ['upstream-nats']
          }
        })
      })

      it('returns spec-derived modes instead of none', async () => {
        const result = await $subject
        expect(result.routerMode).to.equal('interior')
        expect(result.messagingPort).to.equal(5671)
        expect(result.interRouterPort).to.equal(55671)
        expect(result.edgeRouterPort).to.equal(45671)
        expect(result.upstreamRouters).to.eql(['upstream-router'])
        expect(result.natsMode).to.equal('server')
        expect(result.natsServerPort).to.equal(4222)
        expect(result.natsClusterPort).to.equal(6222)
        expect(result.upstreamNatsServers).to.eql(['upstream-nats'])
      })
    })

    context('when fog has an edge router', () => {
      const router = { id: 42, isEdge: true, messagingPort: 1234 }

      beforeEach(() => {
        ioFogManager.findOneWithTags.resolves(buildFogModel({
          ...baseFog,
          getRouter: () => Promise.resolve(router)
        }))
      })

      it('includes router config', async () => {
        const result = await $subject
        expect(result.routerMode).to.equal('edge')
        expect(result.messagingPort).to.equal(1234)
        expect(result.upstreamRouters).to.eql([])
      })
    })

    context('when fog is not found', () => {
      beforeEach(() => {
        ioFogManager.findOneWithTags.resolves(null)
      })

      it('rejects with NotFoundError', () => expect($subject).to.be.rejectedWith(Errors.NotFoundError))
    })
  })

  describe('.getFogListEndPoint()', () => {
    const filters = []
    const fog = buildFogModel({ uuid: 'testUuid', name: 'testName', archId: 1 })

    def('subject', () => $subject.getFogListEndPoint(filters, isCLI, transaction))

    beforeEach(() => {
      stubFogReadDeps($sandbox)
      $sandbox.stub(Validator, 'validate').resolves(true)
      $sandbox.stub(ioFogManager, 'findAllWithTags').resolves([fog])
    })

    it('returns enriched fog list', async () => {
      const result = await $subject
      expect(Validator.validate).to.have.been.calledWith(filters, Validator.schemas.iofogFilters)
      expect(result.fogs).to.have.length(1)
      expect(result.fogs[0]).to.include({ uuid: 'testUuid', routerMode: 'none', natsMode: 'none' })
      expect(result.fogs[0]).to.not.have.property('platformStatus')
    })

    context('when runtime rows are missing but spec has desired modes', () => {
      beforeEach(() => {
        FogPlatformSpecManager.getParsedSpec.resolves({
          fogUuid: 'testUuid',
          generation: 1,
          spec: {
            routerMode: 'edge',
            natsMode: 'leaf',
            messagingPort: 5671,
            natsLeafPort: 7422
          }
        })
      })

      it('returns spec-derived modes and omits platformStatus', async () => {
        const result = await $subject
        expect(result.fogs[0].routerMode).to.equal('edge')
        expect(result.fogs[0].messagingPort).to.equal(5671)
        expect(result.fogs[0].natsMode).to.equal('leaf')
        expect(result.fogs[0].natsLeafPort).to.equal(7422)
        expect(result.fogs[0]).to.not.have.property('platformStatus')
      })
    })
  })

  describe('.generateProvisioningKeyEndPoint()', () => {
    const uuid = 'testUuid'
    const fogData = { uuid }
    const provisionKey = 'provision-key'
    const expirationTime = 155555555 + (20 * 60 * 1000)

    def('subject', () => $subject.generateProvisioningKeyEndPoint(fogData, isCLI, transaction))

    beforeEach(() => {
      $sandbox.stub(Validator, 'validate').resolves(true)
      $sandbox.stub(AppHelper, 'generateUUID').returns(provisionKey)
      $sandbox.stub(ioFogManager, 'findOne').resolves({ uuid })
      $sandbox.stub(ioFogProvisionKeyManager, 'updateOrCreate').callsFake((_where, payload) => Promise.resolve({
        provisionKey: payload.provisionKey,
        expirationTime: payload.expirationTime
      }))
      $sandbox.stub(Date.prototype, 'getTime').returns(155555555)
    })

    it('creates a provisioning key', async () => {
      const result = await $subject
      expect(result).to.eql({ key: provisionKey, expirationTime, caCert: '' })
      expect(ioFogProvisionKeyManager.updateOrCreate).to.have.been.calledOnce
    })

    context('when listener TLS intermediate cert is configured via TLS_PATH_*', () => {
      const fs = require('fs')
      const path = require('path')
      const certDir = path.join(__dirname, '../../tls-cert')

      beforeEach(() => {
        const originalGetBoolean = config.getBoolean.bind(config)
        $sandbox.stub(config, 'getBoolean').callsFake((key, defaultValue = false) => {
          if (key === 'server.devMode') {
            return false
          }
          return originalGetBoolean(key, defaultValue)
        })

        process.env.TLS_PATH_KEY = path.join(certDir, 'tls.key')
        process.env.TLS_PATH_CERT = path.join(certDir, 'tls.crt')
        process.env.TLS_PATH_INTERMEDIATE_CERT = path.join(certDir, 'ca.crt')
      })

      afterEach(() => {
        delete process.env.TLS_PATH_KEY
        delete process.env.TLS_PATH_CERT
        delete process.env.TLS_PATH_INTERMEDIATE_CERT
      })

      it('returns base64-encoded caCert for Edgelet trust store', async () => {
        const expectedCaCert = fs.readFileSync(path.join(certDir, 'ca.crt')).toString('base64')
        const result = await $subject
        expect(result.caCert).to.equal(expectedCaCert)
      })
    })

    context('when listener TLS intermediate cert is configured via TLS_BASE64_*', () => {
      const fs = require('fs')
      const path = require('path')
      const certDir = path.join(__dirname, '../../tls-cert')

      beforeEach(() => {
        const originalGetBoolean = config.getBoolean.bind(config)
        $sandbox.stub(config, 'getBoolean').callsFake((key, defaultValue = false) => {
          if (key === 'server.devMode') {
            return false
          }
          return originalGetBoolean(key, defaultValue)
        })

        const toBase64 = (fileName) => fs.readFileSync(path.join(certDir, fileName)).toString('base64')
        process.env.TLS_BASE64_KEY = toBase64('tls.key')
        process.env.TLS_BASE64_CERT = toBase64('tls.crt')
        process.env.TLS_BASE64_INTERMEDIATE_CERT = toBase64('ca.crt')
      })

      afterEach(() => {
        delete process.env.TLS_BASE64_KEY
        delete process.env.TLS_BASE64_CERT
        delete process.env.TLS_BASE64_INTERMEDIATE_CERT
      })

      it('returns base64-encoded caCert regardless of TLS config encoding', async () => {
        const expectedCaCert = fs.readFileSync(path.join(certDir, 'ca.crt')).toString('base64')
        const result = await $subject
        expect(result.caCert).to.equal(expectedCaCert)
      })
    })

    context('when fog is missing', () => {
      beforeEach(() => {
        ioFogManager.findOne.resolves(null)
      })

      it('rejects with NotFoundError', () => expect($subject).to.be.rejectedWith(Errors.NotFoundError))
    })
  })

  describe('.setFogVersionCommandEndPoint()', () => {
    const uuid = 'testUuid'

    def('fogVersionData', () => ({ uuid, versionCommand: 'upgrade' }))
    def('subject', () => $subject.setFogVersionCommandEndPoint($fogVersionData, isCLI, transaction))

    beforeEach(() => {
      $sandbox.stub(Validator, 'validate').resolves(true)
      $sandbox.stub(ioFogManager, 'findOne').resolves({
        uuid,
        isReadyToUpgrade: true,
        isReadyToRollback: true
      })
      $sandbox.stub(AppHelper, 'generateUUID').returns('provision-key')
      $sandbox.stub(ioFogProvisionKeyManager, 'updateOrCreate').resolves({
        provisionKey: 'provision-key',
        expirationTime: 155555555
      })
      $sandbox.stub(Date.prototype, 'getTime').returns(155555555)
      $sandbox.stub(ioFogVersionCommandManager, 'updateOrCreate').resolves()
      $sandbox.stub(ChangeTrackingService, 'update').resolves()
    })

    it('stores version command after provisioning key refresh', async () => {
      await $subject
      expect(ioFogProvisionKeyManager.updateOrCreate).to.have.been.calledOnce
      expect(ioFogVersionCommandManager.updateOrCreate).to.have.been.calledWith(
        { iofogUuid: uuid },
        { iofogUuid: uuid, versionCommand: 'upgrade', semver: null },
        transaction
      )
      expect(ChangeTrackingService.update).to.have.been.calledWith(uuid, ChangeTrackingService.events.version, transaction)
    })

    context('when semver is provided', () => {
      def('fogVersionData', () => ({ uuid, versionCommand: 'upgrade', semver: '3.2.0' }))

      it('stores semver with version command', async () => {
        await $subject
        expect(ioFogVersionCommandManager.updateOrCreate).to.have.been.calledWith(
          { iofogUuid: uuid },
          { iofogUuid: uuid, versionCommand: 'upgrade', semver: '3.2.0' },
          transaction
        )
      })
    })

    context('when upgrade is not allowed', () => {
      beforeEach(() => {
        ioFogManager.findOne.resolves({ uuid, version: '1.2.0-rc.3', isReadyToUpgrade: false, isReadyToRollback: true })
      })

      it('rejects with ValidationError', () => expect($subject).to.be.rejectedWith(Errors.ValidationError, 'Latest is already installed'))

      ;['1.1.5', 'v1.2.0'].forEach((semver) => {
        context(`but the request names version ${semver}`, () => {
          def('fogVersionData', () => ({ uuid, versionCommand: 'upgrade', semver }))

          it('stores the version command', async () => {
            await $subject
            expect(ioFogVersionCommandManager.updateOrCreate).to.have.been.calledWith(
              { iofogUuid: uuid },
              { iofogUuid: uuid, versionCommand: 'upgrade', semver },
              transaction
            )
          })
        })
      })

      context('and the request names the installed version', () => {
        def('fogVersionData', () => ({ uuid, versionCommand: 'upgrade', semver: 'v1.2.0-rc.3' }))

        it('rejects with ValidationError', () =>
          expect($subject).to.be.rejectedWith(Errors.ValidationError, 'Version v1.2.0-rc.3 is already installed'))
      })
    })
  })

  describe('.setFogRebootCommandEndPoint()', () => {
    const uuid = 'testUuid'
    const fogData = { uuid }

    def('subject', () => $subject.setFogRebootCommandEndPoint(fogData, isCLI, transaction))

    beforeEach(() => {
      $sandbox.stub(Validator, 'validate').resolves(true)
      $sandbox.stub(ioFogManager, 'findOne').resolves({ uuid })
      $sandbox.stub(ChangeTrackingService, 'update').resolves()
    })

    it('queues reboot change tracking', async () => {
      await $subject
      expect(ChangeTrackingService.update).to.have.been.calledWith(uuid, ChangeTrackingService.events.reboot, transaction)
    })
  })

  describe('._deleteFogRouter()', () => {
    const deleted = { id: 2, iofogUuid: 'deletedUuid' }
    const defaultRouter = { id: 1, iofogUuid: 'defaultUuid', isDefault: true }
    const downstream = { id: 3, iofogUuid: 'downstreamUuid' }

    beforeEach(() => {
      $sandbox.stub(RouterManager, 'findOne').callsFake(async ({ isDefault }) => isDefault ? defaultRouter : deleted)
      $sandbox.stub(RouterManager, 'delete').resolves()
      $sandbox.stub(RouterConnectionManager, 'findAllWithRouters').resolves([
        { id: 10, source: downstream, dest: deleted },
        { id: 11, source: defaultRouter, dest: deleted },
        { id: 12, source: deleted, dest: deleted }
      ])
      $sandbox.stub(RouterConnectionManager, 'delete').resolves()
      $sandbox.stub(RouterConnectionManager, 'create').resolves()
      $sandbox.stub(RouterService, 'updateConfig').resolves()
      $sandbox.stub(ChangeTrackingService, 'update').resolves()
      $sandbox.stub(ioFogManager, 'findAll').resolves([])
      $sandbox.stub(CatalogService, 'getRouterCatalogItem').resolves({ id: 1 })
      $sandbox.stub(MicroserviceManager, 'delete').resolves()
    })

    it('connects downstream routers to the default router, but never the default router to itself', async () => {
      await ioFogService._deleteFogRouter({ uuid: 'deletedUuid' }, transaction)

      expect(RouterConnectionManager.create).to.have.been.calledOnceWith({ sourceRouter: downstream.id, destRouter: defaultRouter.id }, transaction)
      expect(RouterConnectionManager.delete).to.have.callCount(3)
      expect(RouterService.updateConfig.args.map(([id]) => id)).to.eql([downstream.id, defaultRouter.id])
    })
  })
})
