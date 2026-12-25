const { expect } = require('chai')
const sinon = require('sinon')

const FogPlatformService = require('../../../src/services/fog-platform-service')
const Constants = require('../../../src/helpers/constants')
const FogManager = require('../../../src/data/managers/iofog-manager')
const FogPlatformSpecManager = require('../../../src/data/managers/fog-platform-spec-manager')
const FogPlatformStatusManager = require('../../../src/data/managers/fog-platform-status-manager')
const RouterManager = require('../../../src/data/managers/router-manager')
const RouterConnectionManager = require('../../../src/data/managers/router-connection-manager')
const NatsInstanceManager = require('../../../src/data/managers/nats-instance-manager')
const NatsConnectionManager = require('../../../src/data/managers/nats-connection-manager')
const IofogService = require('../../../src/services/iofog-service')
const NatsService = require('../../../src/services/nats-service')
const NatsCaService = require('../../../src/services/nats-ca-service')
const ReconcileOutboxManager = require('../../../src/data/managers/reconcile-outbox-manager')
const RouterService = require('../../../src/services/router-service')
const ServiceBridgeConfig = require('../../../src/services/service-bridge-config')
const ChangeTrackingService = require('../../../src/services/change-tracking-service')
const MicroserviceManager = require('../../../src/data/managers/microservice-manager')
const MicroserviceService = require('../../../src/services/microservices-service')
const ApplicationManager = require('../../../src/data/managers/application-manager')
const SecretManager = require('../../../src/data/managers/secret-manager')
const FogPublicKeyManager = require('../../../src/data/managers/iofog-public-key-manager')
const transactionRunner = require('../../../src/helpers/transaction-runner')

describe('Fog platform service', () => {
  def('sandbox', () => sinon.createSandbox())
  const transaction = {}
  const fogUuid = 'fog-abc'

  afterEach(() => $sandbox.restore())

  function stubPhasedRunInTransaction (sandbox, options = {}) {
    const labels = options.labels || null
    sandbox.stub(transactionRunner, 'runInTransaction').callsFake(async (fn, runOptions = {}) => {
      if (labels && runOptions.label) {
        labels.push(runOptions.label)
      }
      return fn(transaction)
    })
    return labels
  }

  describe('.validateSystemFogInvariants()', () => {
    it('rejects non-interior router mode for system fog', () => {
      try {
        FogPlatformService.validateSystemFogInvariants(
          { isSystem: true },
          { routerMode: 'edge', natsMode: 'server' }
        )
        throw new Error('expected validation to fail')
      } catch (error) {
        expect(error.name).to.equal('ValidationError')
      }
    })
  })

  describe('.reconcileFog()', () => {
    const fog = {
      uuid: fogUuid,
      name: 'edge-a',
      isSystem: false,
      host: '10.0.0.5',
      containerEngine: 'edgelet',
      tags: []
    }
    const spec = {
      routerMode: 'edge',
      natsMode: 'leaf',
      host: '10.0.0.5',
      messagingPort: 5671,
      containerEngine: 'edgelet'
    }
    const parsedSpec = { fogUuid, generation: 2, spec }
    const router = {
      id: 11,
      iofogUuid: fogUuid,
      isEdge: true,
      host: '10.0.0.5',
      messagingPort: 5671,
      interRouterPort: null,
      edgeRouterPort: null
    }

    beforeEach(() => {
      stubPhasedRunInTransaction($sandbox)
      $sandbox.stub(FogManager, 'findOneWithTags').resolves({ ...fog })
      $sandbox.stub(FogManager, 'findOne').resolves({ ...fog })
      $sandbox.stub(FogManager, 'update').resolves()
      $sandbox.stub(FogPlatformSpecManager, 'getParsedSpec').resolves(parsedSpec)
      $sandbox.stub(FogPlatformStatusManager, 'getParsedStatus').resolves({
        fogUuid,
        observedGeneration: 1,
        phase: 'Pending'
      })
      $sandbox.stub(FogPlatformStatusManager, 'setPhase').resolves()
      $sandbox.stub(RouterManager, 'findOne').callsFake((query) => {
        if (query && query.isDefault) {
          return Promise.resolve({ id: 1, iofogUuid: 'default', isDefault: true })
        }
        return Promise.resolve({ ...router })
      })
      $sandbox.stub(RouterConnectionManager, 'findAllWithRouters').resolves([])
      $sandbox.stub(NatsInstanceManager, 'findOne').resolves(null)
      $sandbox.stub(NatsInstanceManager, 'findByFog').resolves({ id: 5, isLeaf: true })
      $sandbox.stub(NatsConnectionManager, 'findAllWithNats').resolves([])
      $sandbox.stub(IofogService, '_handleRouterCertificates').resolves(false)
      $sandbox.stub(IofogService, '_reconcileNatsCertificates').resolves(false)
      $sandbox.stub(IofogService, '_updateMicroserviceExtraHosts').resolves()
      $sandbox.stub(NatsService, 'ensureNatsForFogPhased').resolves({})
      $sandbox.stub(NatsService, 'cleanupNatsForFogPhased').resolves()
      $sandbox.stub(NatsCaService, 'ensureCaConfigMap').resolves()
      $sandbox.stub(MicroserviceService, 'refreshNatsConnectionSettingsForFog').resolves()
      $sandbox.stub(ReconcileOutboxManager, 'enqueueNats').resolves()
      $sandbox.stub(ReconcileOutboxManager, 'enqueueFogPlatform').resolves()
      $sandbox.stub(RouterService, 'validateAndReturnUpstreamRouters').resolves([])
      $sandbox.stub(RouterService, 'updateRouter').resolves({
        host: 'localhost',
        messagingPort: router.messagingPort
      })
      $sandbox.stub(RouterService, 'buildFreshRouterMicroserviceConfig').resolves({
        connectors: { 'default-router': { name: 'default-router', host: '10.0.0.1', port: '55671', role: 'edge' } },
        bridges: { tcpListeners: {}, tcpConnectors: {} }
      })
      $sandbox.stub(ServiceBridgeConfig, 'recomputeServiceBridgeConfig').resolves({ bridges: { tcpListeners: {}, tcpConnectors: {} } })
      $sandbox.stub(ChangeTrackingService, 'create').resolves()
      $sandbox.stub(ChangeTrackingService, 'update').resolves()
    })

    it('skips reconcile when platform phase is Deleting', async () => {
      FogPlatformStatusManager.getParsedStatus.resolves({ fogUuid, phase: 'Deleting', observedGeneration: 1 })

      const result = await FogPlatformService.reconcileFog(fogUuid)

      expect(result).to.eql({ skipped: true, reason: 'deleting' })
      expect(FogPlatformStatusManager.setPhase).to.not.have.been.called
      expect(IofogService._handleRouterCertificates).to.not.have.been.called
    })

    it('runs ordered reconcile steps and marks platform Ready', async () => {
      const result = await FogPlatformService.reconcileFog(fogUuid)

      expect(IofogService._handleRouterCertificates).to.have.been.calledOnce
      expect(NatsService.ensureNatsForFogPhased).to.have.been.calledOnce
      expect(RouterService.updateRouter).to.have.been.calledOnce
      expect(RouterService.buildFreshRouterMicroserviceConfig).to.have.been.calledOnceWith(
        router.id,
        spec.containerEngine,
        transaction
      )
      expect(ServiceBridgeConfig.recomputeServiceBridgeConfig).to.have.been.calledOnce
      expect(FogPlatformStatusManager.setPhase).to.have.been.calledWith(
        fogUuid,
        'Ready',
        sinon.match.has('observedGeneration', 2),
        transaction
      )
      expect(FogManager.update).to.have.been.calledWith(
        { uuid: fogUuid },
        { warningMessage: 'HEALTHY' },
        transaction
      )
      expect(result.phase).to.equal('Ready')
    })

    it('is safe to reconcile the same generation twice', async () => {
      await FogPlatformService.reconcileFog(fogUuid)
      await FogPlatformService.reconcileFog(fogUuid)

      expect(RouterService.updateRouter).to.have.been.calledTwice
      expect(RouterService.buildFreshRouterMicroserviceConfig).to.have.been.calledTwice
      expect(ServiceBridgeConfig.recomputeServiceBridgeConfig).to.have.been.calledTwice
    })

    it('uses phased runInTransaction labels from worker call shape (fogUuid only)', async () => {
      const labels = []
      transactionRunner.runInTransaction.callsFake(async (fn, runOptions = {}) => {
        if (runOptions.label) {
          labels.push(runOptions.label)
        }
        return fn(transaction)
      })

      FogPlatformStatusManager.getParsedStatus.resolves({ fogUuid, phase: 'Deleting', observedGeneration: 1 })

      const result = await FogPlatformService.reconcileFog(fogUuid)

      expect(result).to.eql({ skipped: true, reason: 'deleting' })
      expect(labels).to.deep.equal(['fogPlatform.prepare'])
    })

    it('runs cert, nats, platform, and finalize in separate transaction phases', async () => {
      const labels = []
      transactionRunner.runInTransaction.callsFake(async (fn, runOptions = {}) => {
        if (runOptions.label) {
          labels.push(runOptions.label)
        }
        return fn(transaction)
      })

      await FogPlatformService.reconcileFog(fogUuid)

      expect(labels).to.deep.equal([
        'fogPlatform.prepare',
        'fogPlatform.certPrep',
        'fogPlatform.natsConnectionSettings',
        'fogPlatform.platform',
        'fogPlatform.finalize'
      ])
      expect(NatsService.ensureNatsForFogPhased).to.have.been.calledOnce
      expect(NatsService.ensureNatsForFogPhased).to.have.been.calledWith(
        sinon.match.any,
        sinon.match.any
      )
    })

    it('enqueues NATS resolver work when topology changes', async () => {
      NatsInstanceManager.findByFog
        .onCall(0).resolves(null)
        .onCall(1).resolves({ id: 5, isLeaf: true })

      await FogPlatformService.reconcileFog(fogUuid)

      expect(ReconcileOutboxManager.enqueueNats).to.have.been.calledWithMatch({
        reason: 'cluster-routes-changed',
        fogUuids: [fogUuid]
      }, transaction)
    })

    context('when persisted router endpoints change during reconcile', () => {
      const mutableRouter = {
        id: 11,
        iofogUuid: fogUuid,
        isEdge: true,
        host: '10.0.0.1',
        messagingPort: 5671,
        interRouterPort: null,
        edgeRouterPort: null
      }

      beforeEach(() => {
        const hostChangedSpec = {
          ...spec,
          host: '10.0.0.2'
        }
        FogPlatformSpecManager.getParsedSpec.resolves({
          fogUuid,
          generation: 2,
          spec: hostChangedSpec
        })
        FogManager.findOneWithTags.resolves({ ...fog, host: '10.0.0.2' })
        RouterManager.findOne.callsFake((query) => {
          if (query && query.isDefault) {
            return Promise.resolve({ id: 1, iofogUuid: 'default', isDefault: true })
          }
          return Promise.resolve(mutableRouter)
        })
        RouterService.updateRouter.callsFake(async (_router, updates) => {
          Object.assign(mutableRouter, updates)
          return mutableRouter
        })
        RouterConnectionManager.findAllWithRouters.callsFake((query) => {
          if (query && query.destRouter === mutableRouter.id) {
            return Promise.resolve([{ source: { iofogUuid: 'edge-downstream' } }])
          }
          if (query && query.sourceRouter === mutableRouter.id) {
            return Promise.resolve([])
          }
          return Promise.resolve([])
        })
      })

      it('enqueues downstream fog platform reconcile after upstream finalize', async () => {
        await FogPlatformService.reconcileFog(fogUuid)

        expect(ReconcileOutboxManager.enqueueFogPlatform).to.have.been.calledWith({
          fogUuid: 'edge-downstream',
          reason: 'spec-changed'
        }, transaction)
      })
    })

    context('when upstreamRouters is omitted from spec', () => {
      it('passes undefined to validateAndReturnUpstreamRouters on first create', async () => {
        RouterManager.findOne.callsFake((query) => {
          if (query && query.isDefault) {
            return Promise.resolve({ id: 1, iofogUuid: 'default', isDefault: true })
          }
          if (query && query.iofogUuid === fogUuid) {
            return Promise.resolve(null)
          }
          return Promise.resolve(null)
        })
        RouterConnectionManager.findAllWithRouters.resolves([])
        RouterService.validateAndReturnUpstreamRouters.resolves([{ id: 1, iofogUuid: 'default' }])
        $sandbox.stub(RouterService, 'createRouterForFog').resolves({
          id: 99,
          iofogUuid: fogUuid,
          isEdge: true
        })

        await FogPlatformService.reconcileFog(fogUuid)

        expect(RouterService.validateAndReturnUpstreamRouters).to.have.been.calledWith(
          undefined,
          false,
          sinon.match({ id: 1, isDefault: true }),
          transaction
        )
        expect(RouterService.createRouterForFog).to.have.been.calledOnce
        expect(RouterService.updateRouter).to.not.have.been.called
      })

      it('preserves existing upstream connections when spec omits upstreamRouters', async () => {
        const upstreamConnection = {
          dest: { id: 1, iofogUuid: 'default', isDefault: true }
        }
        RouterConnectionManager.findAllWithRouters.resolves([upstreamConnection])
        RouterService.validateAndReturnUpstreamRouters.resolves([{ id: 1, iofogUuid: 'default' }])

        await FogPlatformService.reconcileFog(fogUuid)

        expect(RouterService.validateAndReturnUpstreamRouters).to.have.been.calledWith(
          [Constants.DEFAULT_ROUTER_NAME],
          false,
          sinon.match({ id: 1, isDefault: true }),
          transaction,
          fogUuid
        )
      })

      it('passes explicit empty upstreamRouters without applying defaults', async () => {
        FogPlatformSpecManager.getParsedSpec.resolves({
          fogUuid,
          generation: 2,
          spec: { ...spec, upstreamRouters: [] }
        })
        RouterConnectionManager.findAllWithRouters.resolves([])

        await FogPlatformService.reconcileFog(fogUuid)

        expect(RouterService.validateAndReturnUpstreamRouters).to.have.been.calledWith(
          [],
          false,
          sinon.match({ id: 1, isDefault: true }),
          transaction
        )
      })
    })

    context('when upstreamNatsServers is omitted from spec', () => {
      it('preserves existing NATS upstream connections during reconcile prepare', async () => {
        NatsInstanceManager.findOne.resolves({ id: 1, isHub: true, iofogUuid: 'hub' })
        NatsInstanceManager.findByFog.resolves({ id: 5, isLeaf: true, iofogUuid: fogUuid })
        NatsConnectionManager.findAllWithNats.resolves([
          { dest: { id: 1, isHub: true, iofogUuid: 'hub' } }
        ])

        await FogPlatformService.reconcileFog(fogUuid)

        expect(NatsService.ensureNatsForFogPhased).to.have.been.calledWith(
          sinon.match.any,
          sinon.match.has('upstreamNatsServers', ['default-nats-hub'])
        )
      })
    })

    function volumeMountUpdates () {
      return ChangeTrackingService.update.getCalls().filter(
        (call) => call.args[1] === ChangeTrackingService.events.volumeMounts
      )
    }

    it('sets volumeMounts only when certificate prep writes a secret', async () => {
      IofogService._handleRouterCertificates.resolves(true)

      await FogPlatformService.reconcileFog(fogUuid)

      expect(volumeMountUpdates()).to.have.lengthOf(1)
      expect(volumeMountUpdates()[0].args[0]).to.equal(fogUuid)
    })

    it('does not set volumeMounts when stored certificates already list the operator host', async () => {
      IofogService._handleRouterCertificates.resolves(false)
      IofogService._reconcileNatsCertificates.resolves(false)

      await FogPlatformService.reconcileFog(fogUuid)

      expect(volumeMountUpdates()).to.have.lengthOf(0)
    })

    it('passes enriched fog data to router and NATS certificate prep', async () => {
      const enrichedFog = {
        ...fog,
        host: 'row.example',
        ipAddress: '10.9.9.9',
        ipAddressExternal: '203.0.113.4'
      }
      FogManager.findOneWithTags.resolves(enrichedFog)
      FogPlatformSpecManager.getParsedSpec.resolves({
        fogUuid,
        generation: 2,
        spec: { ...spec, host: 'spec.example' }
      })

      await FogPlatformService.reconcileFog(fogUuid)

      const expectedFog = sinon.match({
        host: 'spec.example',
        ipAddress: '10.9.9.9',
        ipAddressExternal: '203.0.113.4'
      })
      expect(IofogService._handleRouterCertificates).to.have.been.calledWith(
        expectedFog,
        fogUuid,
        false,
        transaction
      )
      expect(IofogService._reconcileNatsCertificates).to.have.been.calledWith(
        expectedFog,
        false,
        transaction
      )
    })

    it('replaces router certificates when router mode crosses none', async () => {
      RouterManager.findOne.callsFake((query) => {
        if (query && query.isDefault) {
          return Promise.resolve({ id: 1, iofogUuid: 'default', isDefault: true })
        }
        return Promise.resolve(null)
      })
      $sandbox.stub(RouterService, 'createRouterForFog').resolves({
        id: 99,
        iofogUuid: fogUuid,
        isEdge: true
      })

      await FogPlatformService.reconcileFog(fogUuid)

      expect(IofogService._handleRouterCertificates).to.have.been.calledWith(
        sinon.match({ host: spec.host }),
        fogUuid,
        true,
        transaction
      )
    })

    it('does not rotate router certificates when switching between edge and interior', async () => {
      FogPlatformSpecManager.getParsedSpec.resolves({
        fogUuid,
        generation: 2,
        spec: { ...spec, routerMode: 'interior' }
      })

      await FogPlatformService.reconcileFog(fogUuid)

      expect(IofogService._handleRouterCertificates).to.have.been.calledWith(
        sinon.match.any,
        fogUuid,
        false,
        transaction
      )
    })

    it('replaces NATS certificates when NATS mode crosses none', async () => {
      NatsInstanceManager.findByFog.onCall(0).resolves(null)

      await FogPlatformService.reconcileFog(fogUuid)

      expect(IofogService._reconcileNatsCertificates).to.have.been.calledWith(
        sinon.match({ host: spec.host }),
        true,
        transaction
      )
    })

    it('does not rotate NATS certificates when switching between leaf and server', async () => {
      NatsInstanceManager.findByFog.resolves({ id: 5, isLeaf: false, iofogUuid: fogUuid })
      FogPlatformSpecManager.getParsedSpec.resolves({
        fogUuid,
        generation: 2,
        spec: { ...spec, natsMode: 'server' }
      })

      await FogPlatformService.reconcileFog(fogUuid)

      expect(IofogService._reconcileNatsCertificates).to.have.been.calledWith(
        sinon.match.any,
        false,
        transaction
      )
    })

    it('does not reissue router certificates when NATS mode enters none', async () => {
      $sandbox.stub(IofogService, '_deleteNatsMicroserviceByFog').resolves()
      FogPlatformSpecManager.getParsedSpec.resolves({
        fogUuid,
        generation: 2,
        spec: { ...spec, natsMode: 'none' }
      })

      await FogPlatformService.reconcileFog(fogUuid)

      expect(IofogService._reconcileNatsCertificates).to.not.have.been.called
      expect(IofogService._handleRouterCertificates).to.have.been.calledWith(
        sinon.match.any,
        fogUuid,
        false,
        transaction
      )
      expect(NatsService.cleanupNatsForFogPhased).to.have.been.calledOnce
    })

    it('updates microservice extra hosts from the operator host when spec and fog hosts match', async () => {
      await FogPlatformService.reconcileFog(fogUuid)

      expect(IofogService._updateMicroserviceExtraHosts).to.have.been.calledOnceWith(
        fogUuid,
        spec.host,
        transaction
      )
    })
  })

  describe('.buildFogDataFromSpecAndFog()', () => {
    it('uses the spec host and copies IP addresses from the fog row', () => {
      const fogData = FogPlatformService.buildFogDataFromSpecAndFog(
        {
          uuid: fogUuid,
          name: 'edge-a',
          host: 'row.example',
          ipAddress: '10.1.1.1',
          ipAddressExternal: '0.0.0.0',
          tags: []
        },
        { host: 'spec.example', routerMode: 'edge', natsMode: 'leaf' }
      )

      expect(fogData.host).to.equal('spec.example')
      expect(fogData.ipAddress).to.equal('10.1.1.1')
      expect(fogData.ipAddressExternal).to.equal('0.0.0.0')
    })

    it('uses the fog host when the spec host is unset', () => {
      const fogData = FogPlatformService.buildFogDataFromSpecAndFog(
        { uuid: fogUuid, name: 'edge-a', host: 'row.example', tags: [] },
        { routerMode: 'edge', natsMode: 'leaf' }
      )

      expect(fogData.host).to.equal('row.example')
    })
  })

  describe('.modeCrossedNone()', () => {
    it('is true only when a mode enters or leaves none', () => {
      expect(FogPlatformService.modeCrossedNone('none', 'edge')).to.equal(true)
      expect(FogPlatformService.modeCrossedNone('leaf', 'none')).to.equal(true)
      expect(FogPlatformService.modeCrossedNone('edge', 'interior')).to.equal(false)
      expect(FogPlatformService.modeCrossedNone('leaf', 'server')).to.equal(false)
      expect(FogPlatformService.modeCrossedNone('edge', 'edge')).to.equal(false)
    })
  })

  describe('.getDownstreamFogUuidsForUpstream()', () => {
    it('returns downstream fogs connected via router and NATS upstream', async () => {
      $sandbox.stub(RouterManager, 'findOne').resolves({ id: 10, iofogUuid: fogUuid })
      $sandbox.stub(RouterConnectionManager, 'findAllWithRouters').resolves([
        { source: { iofogUuid: 'edge-downstream' } }
      ])
      $sandbox.stub(NatsInstanceManager, 'findByFog').resolves({ id: 20, iofogUuid: fogUuid })
      $sandbox.stub(NatsConnectionManager, 'findAllWithNats').resolves([
        { source: { iofogUuid: 'leaf-downstream' } }
      ])

      const result = await FogPlatformService.getDownstreamFogUuidsForUpstream(fogUuid, transaction)

      expect(result).to.have.members(['edge-downstream', 'leaf-downstream'])
    })
  })

  describe('.endpointsChanged()', () => {
    it('detects host and port drift', () => {
      expect(FogPlatformService.endpointsChanged(
        { host: '10.0.0.1', routerHost: '10.0.0.1', messagingPort: '5671' },
        { host: '10.0.0.2', routerHost: '10.0.0.2', messagingPort: '5671' }
      )).to.equal(true)
      expect(FogPlatformService.endpointsChanged(
        { host: '10.0.0.1', routerHost: '10.0.0.1', messagingPort: '5671' },
        { host: '10.0.0.2', routerHost: '10.0.0.1', messagingPort: '5671' }
      )).to.equal(true)
      expect(FogPlatformService.endpointsChanged(
        { host: '10.0.0.1', routerHost: '10.0.0.1', messagingPort: '5671' },
        { host: '10.0.0.1', routerHost: '10.0.0.1', messagingPort: '5671' }
      )).to.equal(false)
    })
  })

  describe('.resolveNatsConfigFromSpec()', () => {
    it('preserves existing NATS upstream connections when spec omits upstreamNatsServers', async () => {
      $sandbox.stub(NatsInstanceManager, 'findOne').resolves({ id: 1, isHub: true, iofogUuid: 'hub' })
      $sandbox.stub(NatsInstanceManager, 'findByFog').resolves({ id: 5, iofogUuid: fogUuid, isLeaf: true })
      $sandbox.stub(NatsConnectionManager, 'findAllWithNats').resolves([
        { dest: { id: 1, iofogUuid: 'hub', isHub: true } }
      ])

      const result = await FogPlatformService.resolveNatsConfigFromSpec(
        fogUuid,
        { natsMode: 'leaf' },
        transaction
      )

      expect(result.upstreamNatsServers).to.eql(['default-nats-hub'])
    })

    it('keeps an empty upstream list when the spec omits upstreamNatsServers', async () => {
      $sandbox.stub(NatsInstanceManager, 'findOne').resolves({ id: 1, isHub: true, iofogUuid: 'hub' })
      $sandbox.stub(NatsInstanceManager, 'findByFog').resolves({ id: 5, iofogUuid: fogUuid, isLeaf: true })
      $sandbox.stub(NatsConnectionManager, 'findAllWithNats').resolves([])

      const result = await FogPlatformService.resolveNatsConfigFromSpec(
        fogUuid,
        { natsMode: 'leaf' },
        transaction
      )

      expect(result.upstreamNatsServers).to.eql([])
    })

    it('leaves the upstream list unset when the agent has no NATS instance', async () => {
      $sandbox.stub(NatsInstanceManager, 'findOne').resolves({ id: 1, isHub: true, iofogUuid: 'hub' })
      $sandbox.stub(NatsInstanceManager, 'findByFog').resolves(null)

      const result = await FogPlatformService.resolveNatsConfigFromSpec(
        fogUuid,
        { natsMode: 'leaf' },
        transaction
      )

      expect(result.upstreamNatsServers).to.equal(undefined)
    })
  })

  describe('.markReconcileFailed()', () => {
    beforeEach(() => {
      $sandbox.stub(FogPlatformStatusManager, 'setPhase').resolves()
      $sandbox.stub(FogManager, 'update').resolves()
    })

    it('marks platform Failed and mirrors warningMessage on fog row', async () => {
      const error = new Error('router create failed')

      await FogPlatformService.markReconcileFailed(fogUuid, error, transaction)

      expect(FogPlatformStatusManager.setPhase).to.have.been.calledOnceWith(
        fogUuid,
        'Failed',
        { keepDeleting: true, lastError: 'router create failed' },
        transaction
      )
      expect(FogManager.update).to.have.been.calledOnceWith(
        { uuid: fogUuid },
        { warningMessage: 'Platform reconcile: router create failed' },
        transaction
      )
    })
  })

  describe('.reconcileFogDelete()', () => {
    const fog = { uuid: fogUuid, name: 'edge-a', containerEngine: 'edgelet' }

    beforeEach(() => {
      $sandbox.stub(FogManager, 'findOne').resolves(fog)
      $sandbox.stub(FogPlatformSpecManager, 'getParsedSpec').resolves({
        fogUuid,
        generation: 1,
        spec: { routerMode: 'edge', natsMode: 'leaf', containerEngine: 'edgelet' }
      })
      $sandbox.stub(IofogService, '_deleteFogRouter').resolves()
      $sandbox.stub(MicroserviceManager, 'findAll').resolves([])
      $sandbox.stub(ApplicationManager, 'delete').resolves()
      $sandbox.stub(ChangeTrackingService, 'update').resolves()
      $sandbox.stub(SecretManager, 'findOne').resolves(null)
      $sandbox.stub(NatsService, 'cleanupNatsForFog').resolves()
      $sandbox.stub(FogPublicKeyManager, 'findByFogUuid').resolves(null)
      $sandbox.stub(FogManager, 'delete').resolves()
    })

    it('tears down router runtime before deleting fog resources', async () => {
      const result = await FogPlatformService.reconcileFogDelete(fogUuid, transaction)

      expect(IofogService._deleteFogRouter).to.have.been.calledBefore(FogManager.delete)
      expect(FogManager.delete).to.have.been.calledOnceWith({ uuid: fogUuid }, transaction)
      expect(NatsService.cleanupNatsForFog).to.have.been.calledOnceWith(fog, transaction)
      expect(result).to.eql({ fogUuid, deleted: true })
    })
  })
})
