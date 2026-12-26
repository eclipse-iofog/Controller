const { expect, assert } = require('chai')
const sinon = require('sinon')

const AgentService = require('../../../src/services/agent-service')
const Validator = require('../../../src/schemas')
const FogProvisionKeyManager = require('../../../src/data/managers/iofog-provision-key-manager')
const MicroserviceManager = require('../../../src/data/managers/microservice-manager')
const ioFogManager = require('../../../src/data/managers/iofog-manager')
const NatsInstanceManager = require('../../../src/data/managers/nats-instance-manager')
const ReconcileOutboxManager = require('../../../src/data/managers/reconcile-outbox-manager')
const FogPlatformStatusManager = require('../../../src/data/managers/fog-platform-status-manager')
const FogKeyService = require('../../../src/services/iofog-key-service')
const AppHelper = require('../../../src/helpers/app-helper')
const ChangeTrackingService = require('../../../src/services/change-tracking-service')
const MicroserviceStatusManager = require('../../../src/data/managers/microservice-status-manager')
const MicroserviceExecStatusManager = require('../../../src/data/managers/microservice-exec-status-manager')
const ApplicationManager = require('../../../src/data/managers/application-manager')
const MicroserviceService = require('../../../src/services/microservices-service')
const RegistryManager = require('../../../src/data/managers/registry-manager')
const TunnelManager = require('../../../src/data/managers/tunnel-manager')
const ioFogVersionCommandManager = require('../../../src/data/managers/iofog-version-command-manager')
const ioFogProvisionKeyManager = require('../../../src/data/managers/iofog-provision-key-manager')
const SecretManager = require('../../../src/data/managers/secret-manager')
const ConfigMapManager = require('../../../src/data/managers/config-map-manager')
const Sequelize = require('sequelize')
const Op = Sequelize.Op
const path = require('path')
const { microserviceState } = require('../../../src/enums/microservice-state')
const FogStates = require('../../../src/enums/fog-state')
const constants = require('../../../src/helpers/constants')
const config = require('../../../src/config')
const Errors = require('../../../src/helpers/errors')
const logger = require('../../../src/logger')

global.appRoot = path.resolve(__dirname)

describe('Agent Service', () => {
  def('subject', () => AgentService)
  def('sandbox', () => sinon.createSandbox())

  afterEach(() => $sandbox.restore())

  describe('.agentProvision()', () => {
    const provisionData = {
      type: 1,
      key: 'dpodkqwdpj',
    }

    const transaction = {}
    const error = 'Error!'

    def('uuid', () => 'testUuid')
    def('token', () => 'testToken')

    def('provisionResponse', () => 'provisionResponse')

    def('subject', () => $subject.agentProvision(provisionData, transaction))
    def('keyPairResponse', () => Promise.resolve({
      publicKey: 'testPublicKey',
      privateKey: 'testPrivateKey',
    }))
    def('storePublicKeyResponse', () => Promise.resolve())
    def('changeTrackingUpdateResponse', () => Promise.resolve())
    def('validatorResponse', () => Promise.resolve(true))
    def('fogProvisionKeyManagerResponse', () => Promise.resolve({
      iofogUuid: $uuid,
      expirationTime: new Date(Date.now() + 3600000),
    }))
    def('microserviceManagerResponse', () => Promise.resolve())
    def('iofogManagerResponse', () => Promise.resolve({
      uuid: $uuid,
    }))
    def('fogKeyServiceGenerateResponse', () => $keyPairResponse)
    def('fogKeyServiceStoreResponse', () => $storePublicKeyResponse)
    def('iofogManagerUpdateResponse', () => Promise.resolve())
    def('fogProvisionKeyManagerDeleteResponse', () => Promise.resolve())

    beforeEach(() => {
      $sandbox.stub(Validator, 'validate').returns($validatorResponse)
      $sandbox.stub(FogProvisionKeyManager, 'findOne').returns($fogProvisionKeyManagerResponse)
      $sandbox.stub(MicroserviceManager, 'findAllWithDependencies').returns($microserviceManagerResponse)
      $sandbox.stub(ioFogManager, 'findOne').returns($iofogManagerResponse)
      $sandbox.stub(FogKeyService, 'generateKeyPair').returns($fogKeyServiceGenerateResponse)
      $sandbox.stub(FogKeyService, 'storePublicKey').returns($fogKeyServiceStoreResponse)
      $sandbox.stub(ChangeTrackingService, 'update').returns($changeTrackingUpdateResponse)
      $sandbox.stub(ioFogManager, 'update').returns($iofogManagerUpdateResponse)
      $sandbox.stub(FogProvisionKeyManager, 'delete').returns($fogProvisionKeyManagerDeleteResponse)
    })

    it('calls Validator#validate() with correct args', async () => {
      await $subject
      expect(Validator.validate).to.have.been.calledWith(provisionData, Validator.schemas.agentProvision)
    })

    context('when Validator#validate() fails', () => {
      def('validatorResponse', () => Promise.reject(error))

      it(`fails with ${error}`, () => {
        return expect($subject).to.be.rejectedWith(error)
      })
    })

    context('when Validator#validate() succeeds', () => {
      it('calls FogProvisionKeyManager.findOne with correct args', async () => {
        await $subject
        expect(FogProvisionKeyManager.findOne).to.have.been.calledWith({
          provisionKey: provisionData.key,
        }, transaction)
      })

      context('when FogProvisionKeyManager#findOne fails', () => {
        const error = 'Error!'

        def('fogProvisionKeyManagerResponse', () => Promise.reject(error))

        it(`fails with "${error}"`, () => {
          return expect($subject).to.be.rejectedWith(error)
        })
      })

      context('when ioFogManager#findOne succeeds', () => {
        it('calls ioFogManager.findOne with correct args', async () => {
          await $subject
          expect(ioFogManager.findOne).to.have.been.calledWith({
            uuid: $uuid,
          }, transaction)
        })

        context('when ioFogManager#findOne fails', () => {
          const error = 'Error!'

          def('iofogManagerResponse', () => Promise.reject(error))

          it(`fails with "${error}"`, () => {
            return expect($subject).to.be.rejectedWith(error)
          })
        })

        context('when ioFogManager#findOne succeeds', () => {
          it('calls MicroserviceManager.findAllWithDependencies with correct args', async () => {
            await $subject
            expect(MicroserviceManager.findAllWithDependencies).to.have.been.calledWith({
              iofogUuid: $uuid,
            }, {}, transaction)
          })

          context('when MicroserviceManager#findAllWithDependencies fails', () => {
            const error = 'Error!'

            def('microserviceManagerResponse', () => Promise.reject(error))

            it(`fails with "${error}"`, () => {
              return expect($subject).to.be.rejectedWith(error)
            })
          })

          context('when MicroserviceManager#findAllWithDependencies succeeds', () => {
            it('calls FogKeyService.generateKeyPair with correct args', async () => {
              await $subject
              expect(FogKeyService.generateKeyPair).to.have.been.calledWith(transaction)
            })

            context('when FogKeyService#generateKeyPair fails', () => {
              const error = 'Error!'

              def('fogKeyServiceGenerateResponse', () => Promise.reject(error))

              it(`fails with "${error}"`, () => {
                return expect($subject).to.be.rejectedWith(error)
              })
            })

            context('when FogKeyService#generateKeyPair succeeds', () => {
              it('calls FogKeyService.storePublicKey with correct args', async () => {
                await $subject
                expect(FogKeyService.storePublicKey).to.have.been.calledWith($uuid, 'testPublicKey', transaction)
              })

              context('when FogKeyService#storePublicKey fails', () => {
                const error = 'Error!'

                def('fogKeyServiceStoreResponse', () => Promise.reject(error))

                it(`fails with "${error}"`, () => {
                  return expect($subject).to.be.rejectedWith(error)
                })
              })

              context('when FogKeyService#storePublicKey succeeds', () => {
                it('calls ioFogManager.update with correct args', async () => {
                  await $subject
                  expect(ioFogManager.update).to.have.been.calledWith({
                    uuid: $uuid,
                  }, {
                    archId: provisionData.type,
                  }, transaction)
                })

                context('when ioFogManager#update fails', () => {
                  const error = 'Error!'

                  def('iofogManagerUpdateResponse', () => Promise.reject(error))

                  it(`fails with "${error}"`, () => {
                    return expect($subject).to.be.rejectedWith(error)
                  })
                })

                context('when ioFogManager#update succeeds', () => {
                  it('calls FogProvisionKeyManager.delete with correct args', async () => {
                    await $subject
                    expect(FogProvisionKeyManager.delete).to.have.been.calledWith({
                      provisionKey: provisionData.key,
                    }, transaction)
                  })

                  context('when FogProvisionKeyManager#delete fails', () => {
                    const error = 'Error!'

                    def('fogProvisionKeyManagerDeleteResponse', () => Promise.reject(error))

                    it(`fails with "${error}"`, () => {
                      return expect($subject).to.be.rejectedWith(error)
                    })
                  })

                  context('when FogProvisionKeyManager#delete succeeds', () => {
                    it('succeeds', () => {
                      return expect($subject).to.eventually.have.property('uuid') &&
                        expect($subject).to.eventually.have.property('privateKey') &&
                        expect($subject).to.eventually.have.property('namespace')
                    })
                  })
                })
              })
            })
          })
        })
      })
    })
  })

  describe('.agentProvision() with engine', () => {
    const transaction = {}
    const provisionDataWithEngine = {
      type: 1,
      key: 'dpodkqwdpj',
      engine: 'edgelet',
    }

    def('uuid', () => 'testUuid')
    def('subject', () => AgentService.agentProvision(provisionDataWithEngine, transaction))
    def('validatorResponse', () => Promise.resolve(true))
    def('fogProvisionKeyManagerResponse', () => Promise.resolve({
      iofogUuid: $uuid,
      expirationTime: new Date(Date.now() + 3600000),
    }))
    def('iofogManagerResponse', () => Promise.resolve({ uuid: $uuid }))
    def('microserviceManagerResponse', () => Promise.resolve())
    def('fogKeyServiceGenerateResponse', () => Promise.resolve({
      publicKey: 'testPublicKey',
      privateKey: 'testPrivateKey',
    }))
    def('fogKeyServiceStoreResponse', () => Promise.resolve())
    def('iofogManagerUpdateResponse', () => Promise.resolve())
    def('fogProvisionKeyManagerDeleteResponse', () => Promise.resolve())
    def('changeTrackingUpdateResponse', () => Promise.resolve())

    beforeEach(() => {
      $sandbox.stub(Validator, 'validate').returns($validatorResponse)
      $sandbox.stub(FogProvisionKeyManager, 'findOne').returns($fogProvisionKeyManagerResponse)
      $sandbox.stub(MicroserviceManager, 'findAllWithDependencies').returns($microserviceManagerResponse)
      $sandbox.stub(ioFogManager, 'findOne').returns($iofogManagerResponse)
      $sandbox.stub(FogKeyService, 'generateKeyPair').returns($fogKeyServiceGenerateResponse)
      $sandbox.stub(FogKeyService, 'storePublicKey').returns($fogKeyServiceStoreResponse)
      $sandbox.stub(ioFogManager, 'update').returns($iofogManagerUpdateResponse)
      $sandbox.stub(FogProvisionKeyManager, 'delete').returns($fogProvisionKeyManagerDeleteResponse)
      $sandbox.stub(ChangeTrackingService, 'update').returns($changeTrackingUpdateResponse)
    })

    it('persists containerEngine from engine field', async () => {
      await $subject
      expect(ioFogManager.update).to.have.been.calledWith({
        uuid: $uuid,
      }, {
        archId: provisionDataWithEngine.type,
        containerEngine: 'edgelet',
      }, transaction)
    })
  })

  describe('.agentDeprovision()', () => {
    const deprovisionData = { microserviceUuids: ['uuid'] }
    const fogManagerUpdateData = { daemonStatus: FogStates.DEPROVISIONED, ipAddress: '0.0.0.0', ipAddressExternal: '0.0.0.0' }

    const transaction = {}
    const error = 'Error!'

    def('uuid', () => 'testUuid')

    def('fog', () => ({
      uuid: $uuid,
    }))

    def('updateAgentResponse', () => 'updateAgentResponse')

    def('subject', () => $subject.agentDeprovision(deprovisionData, $fog, transaction))

    def('validatorResponse', () => Promise.resolve(true))
    def('microserviceStatusUpdateResponse', () => Promise.resolve())
    def('microserviceExecStatusUpdateResponse', () => Promise.resolve())
    def('iofogManagerUpdateResponse', () => Promise.resolve())

    beforeEach(() => {
      $sandbox.stub(Validator, 'validate').returns($validatorResponse)
      $sandbox.stub(MicroserviceStatusManager, 'update').returns($microserviceStatusUpdateResponse)
      $sandbox.stub(MicroserviceExecStatusManager, 'update').returns($microserviceExecStatusUpdateResponse)
      $sandbox.stub(FogKeyService, 'deletePublicKey').returns(Promise.resolve())
      $sandbox.stub(ioFogManager, 'update').returns($iofogManagerUpdateResponse)
    })

    it('calls Validator#validate() with correct args', async () => {
      await $subject
      expect(Validator.validate).to.have.been.calledWith(deprovisionData, Validator.schemas.agentDeprovision)
    })

    context('when Validator#validate() fails', () => {
      def('validatorResponse', () => Promise.reject(error))

      it(`fails with ${error}`, () => {
        return expect($subject).to.be.rejectedWith(error)
      })
    })

    context('when Validator#validate() succeeds', () => {
      it('calls MicroserviceStatusManager.update with correct args', async () => {
        await $subject
        expect(MicroserviceStatusManager.update).to.have.been.calledWith(
            { microserviceUuid: deprovisionData.microserviceUuids },
            { status: microserviceState.DELETING },
            transaction
        )
      })

      context('when MicroserviceStatusManager#update fails', () => {
        const error = 'Error!'

        def('microserviceStatusUpdateResponse', () => Promise.reject(error))

        it(`fails with "${error}"`, () => {
          return expect($subject).to.be.rejectedWith = (error)
        })
      })

      context('when MicroserviceStatusManager#update succeeds', () => {
        it('calls ioFogManager.update with correct args', async () => {
          await $subject
          expect(ioFogManager.update).to.have.been.calledWith({
            uuid: $uuid,
          }, fogManagerUpdateData, transaction)
        })

        context('when ioFogManager#update fails', () => {
          const error = 'Error!'

          def('iofogManagerUpdateResponse', () => Promise.reject(error))

          it(`fails with "${error}"`, () => {
            return expect($subject).to.be.rejectedWith(error)
          })
        })

        context('when ioFogManager#update succeeds', () => {
          it(`succeeds`, () => {
            return expect($subject).to.eventually.equal(undefined)
          })
        })
      })
    })
  })


  describe('.updateAgentConfig()', () => {
    const agentConfig = {
      networkInterface: 'testNetworkInterface',
      containerEngineUrl: 'testContainerEngineUrl',
      diskLimit: 5,
      diskDirectory: 'testDiskDirectory',
      memoryLimit: 15,
      cpuLimit: 25,
      logLimit: 35,
      logDirectory: 'testLogDirectory',
      logFileCount: 15,
      statusFrequency: 40,
      changeFrequency: 45,
      deviceScanFrequency: 50,
      watchdogEnabled: false,
      latitude: 35,
      longitude: 36,
      gpsMode: 'testGpsMode',
      pruningFrequency: 10,
      availableDiskThreshold: 20,
      logLevel: 'INFO',
      timeZone: 'America/Los_Angeles'
    }
    const transaction = {}
    const error = 'Error!'

    def('uuid', () => 'testUuid')

    def('fog', () => ({
      uuid: $uuid,
    }))

    def('token', () => 'testToken')

    def('updateAgentResponse', () => 'updateAgentResponse')

    def('subject', () => $subject.updateAgentConfig(agentConfig, $fog, transaction))

    def('validatorResponse', () => Promise.resolve(true))
    def('deleteUndefinedFieldsResponse', () => expectedFogUpdate)
    def('iofogManagerUpdateResponse', () => Promise.resolve())

    beforeEach(() => {
      $sandbox.stub(Validator, 'validate').returns($validatorResponse)
      $sandbox.stub(AppHelper, 'deleteUndefinedFields').returns($deleteUndefinedFieldsResponse)
      $sandbox.stub(ioFogManager, 'update').returns($iofogManagerUpdateResponse)
    })

    it('calls Validator#validate() with correct args', async () => {
      await $subject
      expect(Validator.validate).to.have.been.calledWith(agentConfig, Validator.schemas.updateAgentConfig)
    })

    context('when Validator#validate() fails', () => {
      def('validatorResponse', () => Promise.reject(error))

      it(`fails with ${error}`, () => {
        return expect($subject).to.be.rejectedWith(error)
      })
    })

    const expectedFogUpdate = {
      networkInterface: agentConfig.networkInterface,
      containerEngineUrl: agentConfig.containerEngineUrl,
      diskLimit: agentConfig.diskLimit,
      diskDirectory: agentConfig.diskDirectory,
      memoryLimit: agentConfig.memoryLimit,
      cpuLimit: agentConfig.cpuLimit,
      logLimit: agentConfig.logLimit,
      logDirectory: agentConfig.logDirectory,
      logFileCount: agentConfig.logFileCount,
      statusFrequency: agentConfig.statusFrequency,
      changeFrequency: agentConfig.changeFrequency,
      watchdogEnabled: agentConfig.watchdogEnabled,
      latitude: agentConfig.latitude,
      longitude: agentConfig.longitude,
      gpsMode: agentConfig.gpsMode,
      gpsDevice: agentConfig.gpsDevice,
      gpsScanFrequency: agentConfig.gpsScanFrequency,
      edgeGuardFrequency: agentConfig.edgeGuardFrequency,
      pruningFrequency: agentConfig.pruningFrequency,
      availableDiskThreshold: agentConfig.availableDiskThreshold,
      logLevel: agentConfig.logLevel,
      timeZone: agentConfig.timeZone
    }

    context('when Validator#validate() succeeds', () => {
      it('calls AppHelper.deleteUndefinedFields with correct args', async () => {
        await $subject
        expect(AppHelper.deleteUndefinedFields).to.have.been.calledWith(expectedFogUpdate)
      })

      context('when AppHelper#deleteUndefinedFields fails', () => {
        const error = 'Error!'

        def('deleteUndefinedFieldsResponse', () => error)

        it(`fails with "${error}"`, () => {
          return expect($subject).to.be.rejectedWith = (error)
        })
      })

      context('when AppHelper#deleteUndefinedFields succeeds', () => {
        it('calls ioFogManager.update with correct args', async () => {
          await $subject
          expect(ioFogManager.update).to.have.been.calledWith({
            uuid: $uuid,
          }, expectedFogUpdate, transaction)
          expect(expectedFogUpdate).to.not.have.property('deviceScanFrequency')
        })

        context('when ioFogManager#update fails', () => {
          const error = 'Error!'

          def('iofogManagerUpdateResponse', () => Promise.reject(error))

          it(`fails with "${error}"`, () => {
            return expect($subject).to.be.rejectedWith(error)
          })
        })

        context('when ioFogManager#update succeeds', () => {
          it(`succeeds`, () => {
            return expect($subject).to.eventually.equal(undefined)
          })
        })
      })
    })
  })

  describe('.getAgentConfig()', () => {
    const transaction = {}
    const fogData = {
      networkInterface: 'eth0',
      containerEngineUrl: 'unix:///run/edgelet/containerd.sock',
      diskLimit: 50,
      diskDirectory: '/var/lib/iofog/',
      memoryLimit: 4096,
      cpuLimit: 80,
      logLimit: 10,
      logDirectory: '/var/log/iofog/',
      logFileCount: 10,
      gpsMode: 'auto',
      gpsDevice: '',
      gpsScanFrequency: 60,
      edgeGuardFrequency: 0,
      statusFrequency: 10,
      changeFrequency: 20,
      watchdogEnabled: false,
      latitude: 0,
      longitude: 0,
      logLevel: 'INFO',
      availableDiskThreshold: 20,
      pruningFrequency: 0,
      timeZone: 'UTC',
      deviceScanFrequency: 50,
    }

    def('uuid', () => 'testUuid')
    def('fog', () => ({ uuid: $uuid }))
    def('subject', () => $subject.getAgentConfig($fog, transaction))

    beforeEach(() => {
      $sandbox.stub(ioFogManager, 'findOne').resolves(fogData)
    })

    it('omits deviceScanFrequency from the agent config payload', async () => {
      const result = await $subject
      expect(result).to.not.have.property('deviceScanFrequency')
      expect(result.statusFrequency).to.equal(fogData.statusFrequency)
      expect(result.edgeGuardFrequency).to.equal(fogData.edgeGuardFrequency)
    })
  })

  describe('.getAgentConfigChanges()', () => {
    const transaction = {}
    const error = 'Error!'

    def('uuid', () => 'testUuid')

    def('fog', () => ({
      uuid: $uuid,
    }))

    def('token', () => 'testToken')

    def('subject', () => $subject.getAgentConfigChanges($fog, transaction))

    def('getByFogIdResponse', () => ({ changes: [], lastUpdated: 'now' }))
    def('updateIfChangedResponse', () => Promise.resolve())

    beforeEach(() => {
      $sandbox.stub(ChangeTrackingService, 'readForAgent').returns($getByFogIdResponse)
      $sandbox.stub(ChangeTrackingService, 'updateIfChanged').returns($updateIfChangedResponse)
    })

    it('calls ChangeTrackingService#readForAgent() with correct args', async () => {
      await $subject
      expect(ChangeTrackingService.readForAgent).to.have.been.calledWith($uuid, transaction)
    })

    it('merges the changes and returns the value that clears them', async () => {
      ChangeTrackingService.readForAgent.resolves({
        changes: [{ config: true, lastUpdated: 'b' }, { volumeMounts: true, lastUpdated: 'a' }],
        lastUpdated: 'now'
      })
      expect(await $subject).to.include({ config: true, volumeMounts: true, reboot: false, lastUpdated: 'now' })
    })

    it('includes additive change flags as false by default', async () => {
      const result = await $subject
      expect(result.models).to.equal(false)
      expect(result.runtimeClasses).to.equal(false)
      expect(result.microserviceModels).to.equal(false)
      expect(result.knowledge).to.equal(false)
      expect(result.microserviceKnowledge).to.equal(false)
      expect(result.prune).to.equal(false)
    })

    context('when ChangeTrackingService#readForAgent() fails', () => {
      def('getByFogIdResponse', () => Promise.reject(error))

      it(`fails with ${error}`, () => {
        return expect($subject).to.be.rejectedWith(error)
      })
    })
  })

  describe('.updateAgentStatus()', () => {
    const microservicesStatus = '[{"id": "testUuid", "containerId":"testContainerId", "status":"RUNNING"' +
      ',"startTime":5325543453454,"operatingDuration":534535435435,"cpuUsage":35,"memoryUsage":45}]'

    const microserviceStatus = {
      'id': 'testUuid',
      'containerId': 'testContainerId',
      'status': 'RUNNING',
      'startTime': 5325543453454,
      'operatingDuration': 534535435435,
      'cpuUsage': 35,
      'memoryUsage': 45,
      'percentage': 50.5,
      'errorMessage': '',
    }

    const microserviceStatusArray = [microserviceStatus]

    const expectedMicroserviceUpdate = {
      containerId: microserviceStatus.containerId,
      status: microserviceStatus.status,
      startTime: microserviceStatus.startTime,
      operatingDuration: microserviceStatus.operatingDuration,
      cpuUsage: microserviceStatus.cpuUsage,
      memoryUsage: microserviceStatus.memoryUsage,
      percentage: microserviceStatus.percentage,
      errorMessage: microserviceStatus.errorMessage,
      imagePullStatus: ''
    }

    const fogStatus = {
      daemonStatus: 'RUNNING',
      daemonOperatingDuration: 25,
      daemonLastStart: 15325235253,
      warningMessage: '',
      memoryUsage: 15,
      diskUsage: 16,
      cpuUsage: 17,
      memoryViolation: false,
      diskViolation: false,
      cpuViolation: false,
      systemAvailableDisk: 1,
      systemAvailableMemory: 1,
      systemTotalCpu: 1.1,
      repositoryCount: 5,
      repositoryStatus: '[]',
      systemTime: 15325235253,
      lastStatusTime: 15325235253,
      ipAddress: 'testIpAddress',
      ipAddressExternal: 'testIpAddressExternal',
      microserviceMessageCounts: '[]',
      availableRuntimes: ['edgelet'],
      runtimeAgentPhase: 'Running',
      controlPlaneQuiesced: false,
      lastCommandTime: 15325235253,
      tunnelStatus: '{}',
      version: '1.0.0',
      isReadyToUpgrade: false,
      isReadyToRollback: false,
      activeVolumeMounts: [],
      volumeMountLastUpdate: 15325235253,
      gpsStatus: 'OK',
      microserviceStatus: microservicesStatus,
    }

    const expectedFogUpdate = {
      daemonStatus: 'RUNNING',
      daemonOperatingDuration: 25,
      daemonLastStart: 15325235253,
      memoryUsage: 15,
      diskUsage: 16,
      cpuUsage: 17,
      memoryViolation: false,
      diskViolation: false,
      cpuViolation: false,
      systemAvailableDisk: 1,
      systemAvailableMemory: 1,
      systemTotalCpu: 1.1,
      securityStatus: 'OK',
      securityViolationInfo: 'No violation',
      repositoryCount: 5,
      repositoryStatus: '[]',
      systemTime: 15325235253,
      lastStatusTime: 15325235253,
      ipAddress: 'testIpAddress',
      ipAddressExternal: 'testIpAddressExternal',
      availableRuntimes: '["edgelet"]',
      lastCommandTime: 15325235253,
      tunnelStatus: '{}',
      version: '1.0.0',
      isReadyToUpgrade: false,
      isReadyToRollback: false,
      activeVolumeMounts: [],
      volumeMountLastUpdate: 15325235253,
      gpsStatus: 'OK',
    }

    const transaction = {}
    const error = 'Error!'

    def('uuid', () => 'testUuid')

    def('fog', () => ({
      uuid: $uuid,
    }))

    def('token', () => 'testToken')

    def('microserviceResponse', () => ({
      iofogUuid: $uuid,
    }))

    def('subject', () => $subject.updateAgentStatus(fogStatus, $fog, transaction))

    def('validatorResponse', () => Promise.resolve(true))
    def('deleteUndefinedFieldsResponse2', () => microserviceStatus)
    def('findOneResponse', () => Promise.resolve({ warningMessage: '' }))
    def('updateResponse', () => Promise.resolve())
    def('jsonParseResponse', () => microserviceStatusArray)
    def('updateMicroserviceStatusesResponse', () => Promise.resolve())
    def('deleteNotRunningResponse', () => Promise.resolve())
    def('findMicroservice', () => Promise.resolve($microserviceResponse))

    def('platformStatusResponse', () => Promise.resolve(null))

    beforeEach(() => {
      $sandbox.useFakeTimers({ now: fogStatus.lastStatusTime, toFake: ['Date'] })
      $sandbox.stub(Validator, 'validate').returns($validatorResponse)
      $sandbox.spy(AppHelper, 'deleteUndefinedFields')
      $sandbox.stub(ioFogManager, 'findOne').returns($findOneResponse)
      $sandbox.stub(FogPlatformStatusManager, 'getParsedStatus').returns($platformStatusResponse)
      $sandbox.stub(ioFogManager, 'update').returns($updateResponse)
      $sandbox.stub(JSON, 'parse').returns($jsonParseResponse)
      $sandbox.stub(MicroserviceStatusManager, 'update').returns($updateMicroserviceStatusesResponse)
      $sandbox.stub(MicroserviceService, 'deleteNotRunningMicroservices').returns($deleteNotRunningResponse)
      $sandbox.stub(MicroserviceManager, 'findOne').returns($findMicroservice)
      $sandbox.stub(MicroserviceManager, 'findAll').resolves([])
    })

    it('calls Validator#validate() with correct args', async () => {
      await $subject
      expect(Validator.validate).to.have.been.calledWith(fogStatus, Validator.schemas.updateAgentStatus)
    })

    context('when Validator#validate() fails', () => {
      def('validatorResponse', () => Promise.reject(error))

      it(`fails with ${error}`, () => {
        return expect($subject).to.be.rejectedWith(error)
      })
    })

    context('when Validator#validate() succeeds', () => {
      it('stringifies availableRuntimes for fog persistence', async () => {
        await $subject
        expect(ioFogManager.update).to.have.been.calledWith({
          uuid: $uuid,
        }, sinon.match.has('availableRuntimes', '["edgelet"]'), transaction)
      })

      context('when AppHelper#deleteUndefinedFields fails', () => {
        const error = 'Error!'

        def('deleteUndefinedFieldsResponse2', () => error)

        it(`fails with "${error}"`, () => {
          return expect($subject).to.be.rejectedWith = (error)
        })
      })

      context('when AppHelper#deleteUndefinedFields succeeds', () => {
        it('calls ioFogManager.update with correct args', async () => {
          await $subject
          expect(ioFogManager.update).to.have.been.calledWith({
            uuid: $uuid,
          }, expectedFogUpdate, transaction)
        })

        context('when ioFogManager#update fails', () => {
          const error = 'Error!'

          def('updateResponse', () => error)

          it(`fails with "${error}"`, () => {
            return expect($subject).to.be.rejectedWith = (error)
          })
        })

        context('when ioFogManager#update succeeds', () => {
          it('calls JSON.parse with correct args', async () => {
            await $subject
            expect(JSON.parse).to.have.been.calledWith(fogStatus.microserviceStatus)
          })

          context('when JSON#parse fails', () => {
            const error = 'Error!'

            def('jsonParseResponse', () => error)

            it(`fails with "${error}"`, () => {
              return expect($subject).to.be.rejectedWith = (error)
            })
          })

          context('when JSON#parse succeeds', () => {
            it('calls AppHelper.deleteUndefinedFields with correct args', async () => {
              await $subject
              expect(AppHelper.deleteUndefinedFields).to.have.been.calledWith(expectedMicroserviceUpdate)
            })

            context('when AppHelper#deleteUndefinedFields fails', () => {
              const error = 'Error!'

              def('$deleteUndefinedFieldsResponse2', () => error)

              it(`fails with "${error}"`, () => {
                return expect($subject).to.be.rejectedWith = (error)
              })
            })

            context('when AppHelper#deleteUndefinedFields succeeds', () => {
              it('calls MicroserviceStatusManager.update with correct args', async () => {
                await $subject
                expect(MicroserviceStatusManager.update).to.have.been.calledWith({
                  microserviceUuid: microserviceStatus.id,
                }, expectedMicroserviceUpdate, transaction)
                assert.equal(microserviceStatus.percentage, 50.5)
                assert.equal(microserviceStatus.errorMessage, '')
              })

              context('when MicroserviceStatusManager#update fails', () => {
                const error = 'Error!'

                def('updateMicroserviceStatusesResponse', () => error)

                it(`fails with "${error}"`, () => {
                  return expect($subject).to.be.rejectedWith = (error)
                })
              })

              context('when MicroserviceStatusManager#update succeeds', () => {
                it('calls MicroserviceService.deleteNotRunningMicroservices with correct args', async () => {
                  await $subject
                  expect(MicroserviceService.deleteNotRunningMicroservices).to.have.been.calledWith($fog, transaction)
                })

                context('when MicroserviceService#deleteNotRunningMicroservices fails', () => {
                  const error = 'Error!'

                  def('deleteNotRunningResponse', () => error)

                  it(`fails with "${error}"`, () => {
                    return expect($subject).to.be.rejectedWith = (error)
                  })
                })

                context('when MicroserviceService#deleteNotRunningMicroservices succeeds', () => {
                  it(`succeeds`, () => {
                    return expect($subject).to.eventually.equal(undefined)
                  })
                })
              })
            })
          })
        })
      })
    })
  })
  describe('.updateAgentStatus() with failure', () => {
    const microservicesStatus = '[{"id": "testUuid", "containerId":"testContainerId", "status":"RUNNING"' +
      ',"startTime":5325543453454,"operatingDuration":534535435435,"cpuUsage":35,"memoryUsage":45}]'

    const microserviceStatus = {
      'id': 'testUuid',
      'containerId': 'testContainerId',
      'status': 'EXITING',
      'startTime': 5325543453454,
      'operatingDuration': 534535435435,
      'cpuUsage': 35,
      'memoryUsage': 45,
      'percentage': 50.5,
      'errorMessage': 'Error mounting volume',
    }

    const microserviceStatusArray = [microserviceStatus]

    const expectedMicroserviceUpdate = {
      containerId: microserviceStatus.containerId,
      status: microserviceStatus.status,
      startTime: 0,
      operatingDuration: 0,
      cpuUsage: 0,
      memoryUsage: 0,
      percentage: microserviceStatus.percentage,
      errorMessage: microserviceStatus.errorMessage,
    }

    const fogStatus = {
      daemonStatus: 'RUNNING',
      daemonOperatingDuration: 25,
      daemonLastStart: 15325235253,
      warningMessage: '',
      memoryUsage: 15,
      diskUsage: 16,
      cpuUsage: 17,
      memoryViolation: false,
      diskViolation: false,
      cpuViolation: false,
      systemAvailableDisk: 1,
      systemAvailableMemory: 1,
      systemTotalCpu: 1.1,
      repositoryCount: 5,
      repositoryStatus: '[]',
      systemTime: 15325235253,
      lastStatusTime: 15325235253,
      ipAddress: 'testIpAddress',
      ipAddressExternal: 'testIpAddressExternal',
      microserviceMessageCounts: '[]',
      availableRuntimes: ['edgelet'],
      runtimeAgentPhase: 'Running',
      controlPlaneQuiesced: false,
      lastCommandTime: 15325235253,
      tunnelStatus: '{}',
      version: '1.0.0',
      isReadyToUpgrade: false,
      isReadyToRollback: false,
      activeVolumeMounts: [],
      volumeMountLastUpdate: 15325235253,
      gpsStatus: 'OK',
      microserviceStatus: microservicesStatus,
    }

    const expectedFogUpdate = {
      daemonStatus: 'RUNNING',
      daemonOperatingDuration: 25,
      daemonLastStart: 15325235253,
      memoryUsage: 15,
      diskUsage: 16,
      cpuUsage: 17,
      memoryViolation: false,
      diskViolation: false,
      cpuViolation: false,
      systemAvailableDisk: 1,
      systemAvailableMemory: 1,
      systemTotalCpu: 1.1,
      securityStatus: 'OK',
      securityViolationInfo: 'No violation',
      repositoryCount: 5,
      repositoryStatus: '[]',
      systemTime: 15325235253,
      lastStatusTime: 15325235253,
      ipAddress: 'testIpAddress',
      ipAddressExternal: 'testIpAddressExternal',
      availableRuntimes: '["edgelet"]',
      lastCommandTime: 15325235253,
      tunnelStatus: '{}',
      version: '1.0.0',
      isReadyToUpgrade: false,
      isReadyToRollback: false,
      activeVolumeMounts: [],
      volumeMountLastUpdate: 15325235253,
      gpsStatus: 'OK',
    }
    def('microserviceResponse', () => ({
      iofogUuid: $uuid,
    }))

    const transaction = {}
    const error = 'Error!'

    def('uuid', () => 'testUuid')

    def('fog', () => ({
      uuid: $uuid,
    }))

    def('token', () => 'testToken')

    def('subject', () => $subject.updateAgentStatus(fogStatus, $fog, transaction))

    def('validatorResponse', () => Promise.resolve(true))
    def('deleteUndefinedFieldsResponse2', () => microserviceStatus)
    def('findOneResponse', () => Promise.resolve({ warningMessage: '' }))
    def('updateResponse', () => Promise.resolve())
    def('jsonParseResponse', () => microserviceStatusArray)
    def('updateMicroserviceStatusesResponse', () => Promise.resolve())
    def('deleteNotRunningResponse', () => Promise.resolve())
    def('findMicroservice', () => Promise.resolve($microserviceResponse))
    def('platformStatusResponse', () => Promise.resolve(null))

    beforeEach(() => {
      $sandbox.useFakeTimers({ now: fogStatus.lastStatusTime, toFake: ['Date'] })
      $sandbox.stub(Validator, 'validate').returns($validatorResponse)
      $sandbox.spy(AppHelper, 'deleteUndefinedFields')
      $sandbox.stub(ioFogManager, 'findOne').returns($findOneResponse)
      $sandbox.stub(FogPlatformStatusManager, 'getParsedStatus').returns($platformStatusResponse)
      $sandbox.stub(ioFogManager, 'update').returns($updateResponse)
      $sandbox.stub(JSON, 'parse').returns($jsonParseResponse)
      $sandbox.stub(MicroserviceStatusManager, 'update').returns($updateMicroserviceStatusesResponse)
      $sandbox.stub(MicroserviceService, 'deleteNotRunningMicroservices').returns($deleteNotRunningResponse)
      $sandbox.stub(MicroserviceManager, 'findOne').returns($findMicroservice)
      $sandbox.stub(MicroserviceManager, 'findAll').resolves([])
    })

    it('calls Validator#validate() with correct args', async () => {
      await $subject
      expect(Validator.validate).to.have.been.calledWith(fogStatus, Validator.schemas.updateAgentStatus)
    })

    context('when Validator#validate() fails', () => {
      def('validatorResponse', () => Promise.reject(error))

      it(`fails with ${error}`, () => {
        return expect($subject).to.be.rejectedWith(error)
      })
    })

    context('when Validator#validate() succeeds', () => {
      it('persists Edgelet availableRuntimes on fog update', async () => {
        await $subject
        expect(ioFogManager.update).to.have.been.calledWith({
          uuid: $uuid,
        }, expectedFogUpdate, transaction)
      })

      context('when AppHelper#deleteUndefinedFields fails', () => {
        const error = 'Error!'

        def('deleteUndefinedFieldsResponse2', () => error)

        it(`fails with "${error}"`, () => {
          return expect($subject).to.be.rejectedWith = (error)
        })
      })

      context('when AppHelper#deleteUndefinedFields succeeds', () => {
        it('calls ioFogManager.update with correct args', async () => {
          await $subject
          expect(ioFogManager.update).to.have.been.calledWith({
            uuid: $uuid,
          }, expectedFogUpdate, transaction)
        })

        context('when ioFogManager#update fails', () => {
          const error = 'Error!'

          def('updateResponse', () => error)

          it(`fails with "${error}"`, () => {
            return expect($subject).to.be.rejectedWith = (error)
          })
        })

        context('when ioFogManager#update succeeds', () => {
          it('calls JSON.parse with correct args', async () => {
            await $subject
            expect(JSON.parse).to.have.been.calledWith(fogStatus.microserviceStatus)
          })

          context('when JSON#parse fails', () => {
            const error = 'Error!'

            def('jsonParseResponse', () => error)

            it(`fails with "${error}"`, () => {
              return expect($subject).to.be.rejectedWith = (error)
            })
          })

          context('when JSON#parse succeeds', () => {
            it('calls AppHelper.deleteUndefinedFields with correct args', async () => {
              await $subject
              expect(AppHelper.deleteUndefinedFields).to.have.been.calledWith(expectedMicroserviceUpdate)
            })

            context('when AppHelper#deleteUndefinedFields fails', () => {
              const error = 'Error!'

              def('$deleteUndefinedFieldsResponse2', () => error)

              it(`fails with "${error}"`, () => {
                return expect($subject).to.be.rejectedWith = (error)
              })
            })

            context('when AppHelper#deleteUndefinedFields succeeds', () => {
              it('calls MicroserviceStatusManager.update with correct args', async () => {
                await $subject
                expect(MicroserviceStatusManager.update).to.have.been.calledWith({
                  microserviceUuid: microserviceStatus.id,
                }, expectedMicroserviceUpdate, transaction)
                assert.equal(microserviceStatus.percentage, 50.5)
                assert.equal(microserviceStatus.errorMessage, 'Error mounting volume')
              })

              context('when MicroserviceStatusManager#update fails', () => {
                const error = 'Error!'

                def('updateMicroserviceStatusesResponse', () => error)

                it(`fails with "${error}"`, () => {
                  return expect($subject).to.be.rejectedWith = (error)
                })
              })

              context('when MicroserviceStatusManager#update succeeds', () => {
                it('calls MicroserviceService.deleteNotRunningMicroservices with correct args', async () => {
                  await $subject
                  expect(MicroserviceService.deleteNotRunningMicroservices).to.have.been.calledWith($fog, transaction)
                })

                context('when MicroserviceService#deleteNotRunningMicroservices fails', () => {
                  const error = 'Error!'

                  def('deleteNotRunningResponse', () => error)

                  it(`fails with "${error}"`, () => {
                    return expect($subject).to.be.rejectedWith = (error)
                  })
                })

                context('when MicroserviceService#deleteNotRunningMicroservices succeeds', () => {
                  it(`succeeds`, () => {
                    return expect($subject).to.eventually.equal(undefined)
                  })
                })
              })
            })
          })
        })
      })
    })
  })

  describe('.updateAgentStatus() platform reconcile gating', () => {
    const microservicesStatus = '[{"id": "testUuid", "containerId":"testContainerId", "status":"RUNNING"}]'
    const transaction = {}

    const baseAgentStatus = {
      daemonStatus: 'RUNNING',
      daemonOperatingDuration: 25,
      warningMessage: '',
      memoryUsage: 15,
      diskUsage: 16,
      cpuUsage: 17,
      memoryViolation: false,
      diskViolation: false,
      cpuViolation: false,
      systemAvailableDisk: 1,
      systemAvailableMemory: 1,
      systemTotalCpu: 1.1,
      repositoryCount: 5,
      repositoryStatus: '[]',
      systemTime: 15325235253,
      lastStatusTime: 15325235253,
      ipAddress: 'testIpAddress',
      ipAddressExternal: 'testIpAddressExternal',
      microserviceStatus: microservicesStatus,
    }

    def('uuid', () => 'testUuid')
    def('fog', () => ({ uuid: $uuid }))
    def('platformPhase', () => 'Progressing')
    def('existingWarningMessage', () => 'HEALTHY')
    def('subject', () => AgentService.updateAgentStatus(baseAgentStatus, $fog, transaction))

    beforeEach(() => {
      $sandbox.stub(logger, 'warn')
      $sandbox.stub(Validator, 'validate').resolves(true)
      $sandbox.stub(ioFogManager, 'findOne').resolves({ warningMessage: $existingWarningMessage })
      $sandbox.stub(FogPlatformStatusManager, 'getParsedStatus').resolves(
        $platformPhase ? { fogUuid: $uuid, phase: $platformPhase } : null
      )
      $sandbox.stub(ioFogManager, 'update').resolves()
      $sandbox.stub(JSON, 'parse').returns([])
      $sandbox.stub(MicroserviceService, 'deleteNotRunningMicroservices').resolves()
      $sandbox.stub(MicroserviceManager, 'findAll').resolves([])
    })

    it('forces daemonStatus WARNING when platform phase is Progressing', async () => {
      await $subject
      expect(ioFogManager.update).to.have.been.calledWith(
        { uuid: $uuid },
        sinon.match.has('daemonStatus', FogStates.WARNING),
        transaction
      )
    })

    context('when platform phase is Ready', () => {
      def('platformPhase', () => 'Ready')

      it('accepts agent daemonStatus', async () => {
        await $subject
        expect(ioFogManager.update).to.have.been.calledWith(
          { uuid: $uuid },
          sinon.match.has('daemonStatus', 'RUNNING'),
          transaction
        )
      })
    })

    context('when platform phase is Deleting', () => {
      def('platformPhase', () => 'Deleting')

      it('accepts agent daemonStatus', async () => {
        await $subject
        expect(ioFogManager.update).to.have.been.calledWith(
          { uuid: $uuid },
          sinon.match.has('daemonStatus', 'RUNNING'),
          transaction
        )
      })
    })

    context('when platform status is missing but warningMessage has migration prefix', () => {
      def('platformPhase', () => null)
      def('existingWarningMessage', () => 'Platform reconcile: router create failed')

      it('forces daemonStatus WARNING for migration compatibility', async () => {
        await $subject
        expect(ioFogManager.update).to.have.been.calledWith(
          { uuid: $uuid },
          sinon.match.has('daemonStatus', FogStates.WARNING),
          transaction
        )
      })
    })
  })

  describe('.getAgentMicroservices()', () => {
    const transaction = {}
    const error = 'Error!'

    const extraHost = {
      name: 'testExtraHost',
      value: '1.2.3.4'
    }

    const microserviceWithValidImage = {
      uuid: 'testMicroserviceUuid',
      applicationId: 1,
      imageId: '',
      config: '{}',
      rebuild: false,
      rootHostAccess: false,
      logSize: constants.MICROSERVICE_DEFAULT_LOG_SIZE,
      ports: 'testPorts',
      volumeMappings: 'testVolumeMappings',
      delete: false,
      deleteWithCleanup: false,
      isController: true,
      catalogItem: {
        images: [{
          archId: 1,
          containerImage: 'testContainerImage',
        },
        ],
        registry: {
          id: 10,
        },
      },
      env: [
        {
          key: 'ENV_VAR1',
          value: 'value1',
        },
      ],
      extraHosts: [extraHost],
      cmd: [
        {
          id: 1,
          cmd: 'ls',
        },
        {
          id: 1,
          cmd: '-l',
        },
      ],
    }

    const microserviceWithInvalidImage = {
      uuid: 'testMicroserviceUuid',
      imageId: '',
      config: '{}',
      rebuild: false,
      rootHostAccess: false,
      logSize: constants.MICROSERVICE_DEFAULT_LOG_SIZE,
      ports: 'testPorts',
      volumeMappings: 'testVolumeMappings',
      delete: false,
      deleteWithCleanup: false,
      catalogItem: {
        images: [{
          archId: 3,
          containerImage: 'testContainerImage',
        },
        ],
        registry: {
          id: 10,
        },
      },
    }



    const microserviceResponse = {
      microservices: [{
        uuid: 'testMicroserviceUuid',
        imageId: 'testContainerImage',
        config: '{}',
        rebuild: false,
        rootHostAccess: false,
        logSize: constants.MICROSERVICE_DEFAULT_LOG_SIZE,
        portMappings: 'testPorts',
        volumeMappings: 'testVolumeMappings',
        delete: false,
        deleteWithCleanup: false,
        registryId: 10,
        env: [
          {
            key: 'ENV_VAR1',
            value: 'value1',
          },
        ],
        cmd: [
          'ls',
          '-l',
        ],
        extraHosts: [`${extraHost.name}:${extraHost.value}`]
      }],
    }

    def('uuid', () => 'testUuid')
    def('archId', () => 1)

    def('fog', () => ({
      uuid: $uuid,
      archId: $archId,
    }))

    def('token', () => 'testToken')

    def('subject', () => $subject.getAgentMicroservices($fog, transaction))

    def('findAllMicroservicesResponse', () => Promise.resolve([microserviceWithValidImage, microserviceWithInvalidImage]))
    def('updateResponse', () => Promise.resolve([]))

    beforeEach(() => {
      $sandbox.stub(MicroserviceManager, 'findAllActiveApplicationMicroservices').returns($findAllMicroservicesResponse)
      $sandbox.stub(MicroserviceManager, 'update').returns($updateResponse)
      $sandbox.stub(ApplicationManager, 'findOne').returns(Promise.resolve({ name: 'testApp' }))
      $sandbox.stub(MicroserviceService, 'isMicroserviceRouter').returns(Promise.resolve(false))
      $sandbox.stub(MicroserviceService, 'isMicroserviceNats').returns(Promise.resolve(false))
    })

    it('calls MicroserviceManager#findAllActiveApplicationMicroservices() with correct args', async () => {
      await $subject
      expect(MicroserviceManager.findAllActiveApplicationMicroservices).to.have.been.calledWith($uuid, transaction)
    })

    context('when MicroserviceManager#findAllActiveApplicationMicroservices() fails', () => {
      def('findAllMicroservicesResponse', () => Promise.reject(error))

      it(`fails with ${error}`, () => {
        return expect($subject).to.be.rejectedWith(error)
      })
    })

    context('when MicroserviceManager#findAllActiveApplicationMicroservices() succeeds', () => {
      it('leaves a microservice without a rebuild request alone', async () => {
        await $subject
        expect(MicroserviceManager.update).to.not.have.been.called
      })

      context('when MicroserviceManager#update succeeds', () => {
        def('findAllMicroservicesResponse', () => Promise.resolve([{ ...microserviceWithValidImage, rebuild: true }]))

        it('calls MicroserviceManager.update with correct args', async () => {
          await $subject
          expect(MicroserviceManager.update).to.have.been.calledWith({
            uuid: microserviceWithValidImage.uuid,
          }, {
            rebuild: false,
          }, transaction)
        })

        context('when MicroserviceManager#update fails', () => {
          const error = 'Error!'

          def('updateResponse', () => error)

          it(`fails with "${error}"`, () => {
            return expect($subject).to.be.rejectedWith = (error)
          })
        })

        context('when MicroserviceManager#update succeeds', () => {
          it(`succeeds`, async () => {
            const result = await $subject
            expect(result.microservices).to.have.length(1)
            const msvc = result.microservices[0]
            expect(msvc.uuid).to.equal(microserviceResponse.microservices[0].uuid)
            expect(msvc.imageId).to.equal(microserviceResponse.microservices[0].imageId)
            expect(msvc.application).to.equal('testApp')
            expect(msvc.registryId).to.equal(microserviceResponse.microservices[0].registryId)
            expect(msvc.cmd).to.deep.equal(microserviceResponse.microservices[0].cmd)
            expect(msvc.commands).to.deep.equal(microserviceResponse.microservices[0].cmd)
            expect(msvc.extraHosts).to.deep.equal(microserviceResponse.microservices[0].extraHosts)
            expect(msvc.isController).to.equal(true)
            expect(msvc.isRouter).to.equal(false)
            expect(msvc.isNats).to.equal(false)
          })

          it('includes volume mapping scope from the persisted mapping', async () => {
            const volumeMappings = [{
              hostDestination: 'nodered-config',
              containerDestination: '/data',
              accessMode: 'rw',
              type: 'volume',
              scope: 'shared'
            }]
            MicroserviceManager.findAllActiveApplicationMicroservices.resolves([{
              ...microserviceWithValidImage,
              volumeMappings
            }])

            const result = await $subject
            expect(result.microservices[0].volumeMappings).to.eql(volumeMappings)
            expect(result.microservices[0].volumeMappings[0].scope).to.equal('shared')
          })

          it('emits catalog models and omits empty argv arrays', async () => {
            MicroserviceManager.findAllActiveApplicationMicroservices.resolves([{
              ...microserviceWithValidImage,
              cmd: [],
              entrypoint: [],
              microserviceModel: { bindPath: '/models', permissions: 'ro' },
              modelItems: [{ id: 1, name: 'test-model' }],
              cpus: 1.5,
              workingDir: '/app'
            }])

            const result = await $subject
            const msvc = result.microservices[0]
            expect(msvc).to.not.have.property('entrypoint')
            expect(msvc).to.not.have.property('commands')
            expect(msvc.cmd).to.eql([])
            expect(msvc.models).to.eql({
              bindPath: '/models',
              permissions: 'ro',
              items: [{ name: 'test-model' }]
            })
            expect(msvc).to.not.have.property('knowledge')
            expect(msvc.cpus).to.equal(1.5)
            expect(msvc.workingDir).to.equal('/app')
          })

          it('emits knowledge item names and omits an empty catalog', async () => {
            MicroserviceManager.findAllActiveApplicationMicroservices.resolves([{
              ...microserviceWithValidImage,
              microserviceKnowledge: { bindPath: '/knowledge', permissions: 'ro' },
              knowledgeItems: [{ id: 1, name: 'product-docs' }]
            }])

            const result = await $subject
            expect(result.microservices[0].knowledge).to.eql({
              bindPath: '/knowledge',
              permissions: 'ro',
              items: [{ name: 'product-docs' }]
            })
            expect(result.microservices[0].knowledge.items[0]).to.not.have.property('uuid')
          })
        })
      })
    })
  })

  describe('.getAgentMicroservice()', () => {
    const transaction = {}
    const error = 'Error!'

    const microservice = {
      uuid: 'testMicroserviceUuid',
      imageId: 'testContainerImage',
      config: '{}',
      rebuild: false,
      rootHostAccess: false,
      logSize: constants.MICROSERVICE_DEFAULT_LOG_SIZE,
      portMappings: 'testPorts',
      volumeMappings: 'testVolumeMappings',
      delete: false,
      deleteWithCleanup: false,
      registryId: 10,
    }

    const microserviceResponse = {
      microservice: microservice,
    }

    def('uuid', () => 'testUuid')
    def('microserviceUuid', () => 'testMicroserviceUuid')

    def('fog', () => ({
      uuid: $uuid,
    }))

    def('token', () => 'testToken')

    def('subject', () => $subject.getAgentMicroservice($microserviceUuid, $fog, transaction))

    def('findMicroserviceResponse', () => Promise.resolve(microservice))

    beforeEach(() => {
      $sandbox.stub(MicroserviceManager, 'findOneWithDependencies').returns($findMicroserviceResponse)
    })

    it('calls MicroserviceManager#findOneWithDependencies() with correct args', async () => {
      await $subject
      expect(MicroserviceManager.findOneWithDependencies).to.have.been.calledWith({
        uuid: $microserviceUuid,
        iofogUuid: $uuid,
      }, {}, transaction)
    })

    context('when MicroserviceManager#findOneWithDependencies() fails', () => {
      def('findMicroserviceResponse', () => Promise.reject(error))

      it(`fails with ${error}`, () => {
        return expect($subject).to.be.rejectedWith(error)
      })
    })

    context('when MicroserviceManager#findOneWithDependencies() succeeds', () => {
      it(`succeeds`, () => {
        return expect($subject).to.eventually.deep.equal(microserviceResponse)
      })
    })
  })

  describe('.getAgentRegistries()', () => {
    const transaction = {}
    const error = 'Error!'

    def('uuid', () => 'testUuid')
    def('userId', () => 15)

    def('fog', () => ({
      uuid: $uuid,
      userId: $userId,
    }))

    def('token', () => 'testToken')

    def('subject', () => $subject.getAgentRegistries($fog, transaction))

    def('getAgentRegistriesResponse', () => Promise.resolve([]))

    beforeEach(() => {
      $sandbox.stub(RegistryManager, 'findAll').returns($getAgentRegistriesResponse)
    })

    it('calls RegistryManager#findAll() with correct args', async () => {
      await $subject
      expect(RegistryManager.findAll).to.have.been.calledWith({}, transaction)
    })

    context('when RegistryManager#findAll() fails', () => {
      def('getAgentRegistriesResponse', () => Promise.reject(error))

      it(`fails with ${error}`, () => {
        return expect($subject).to.be.rejectedWith(error)
      })
    })

    context('when RegistryManager#findAll() succeeds', () => {
      it(`succeeds`, () => {
        return expect($subject).to.eventually.have.property('registries')
      })

      context('with registry rows', () => {
        def('getAgentRegistriesResponse', () => Promise.resolve([{
          id: 3,
          url: 'https://huggingface.co',
          isPublic: true,
          username: '',
          password: '',
          userEmail: '',
          type: 'hf',
          ca: null,
          insecure: false
        }, {
          id: 4,
          url: 'https://registry.example.com',
          isPublic: false,
          username: 'user',
          password: 'secret',
          userEmail: 'user@example.com',
          type: 'oci',
          ca: 'Y2VydA==',
          insecure: true
        }]))

        it('includes type, ca, and insecure on every registry', async () => {
          const result = await $subject
          expect(result.registries).to.eql([{
            id: 3,
            url: 'https://huggingface.co',
            isPublic: true,
            username: '',
            password: '',
            userEmail: '',
            type: 'hf',
            ca: '',
            insecure: false
          }, {
            id: 4,
            url: 'https://registry.example.com',
            isPublic: false,
            username: 'user',
            password: 'secret',
            userEmail: 'user@example.com',
            type: 'oci',
            ca: 'Y2VydA==',
            insecure: true
          }])
        })
      })
    })
  })

  describe('.getAgentTunnel()', () => {
    const transaction = {}
    const error = 'Error!'

    def('uuid', () => 'testUuid')

    def('fog', () => ({
      uuid: $uuid,
    }))

    def('token', () => 'testToken')

    def('subject', () => $subject.getAgentTunnel($fog, transaction))

    def('getTunnelResponse', () => Promise.resolve({}))

    beforeEach(() => {
      $sandbox.stub(TunnelManager, 'findOne').returns($getTunnelResponse)
    })

    it('calls TunnelManager#findOne() with correct args', async () => {
      await $subject
      expect(TunnelManager.findOne).to.have.been.calledWith({
        iofogUuid: $uuid,
      }, transaction)
    })

    context('when TunnelManager#findOne() fails', () => {
      def('getTunnelResponse', () => Promise.reject(error))

      it(`fails with ${error}`, () => {
        return expect($subject).to.be.rejectedWith(error)
      })
    })

    context('when TunnelManager#findOne() succeeds', () => {
      it(`succeeds`, () => {
        return expect($subject).to.eventually.have.property('tunnel')
      })
    })
  })

  describe('.getAgentChangeVersionCommand()', () => {
    const transaction = {}
    const error = 'Error!'

    def('uuid', () => 'testUuid')

    def('fog', () => ({
      uuid: $uuid,
    }))

    def('versionCommandLine', () => 'testVersionCommand')
    def('versionCommand', () => ({
      versionCommand: $versionCommandLine,
    }))

    def('provisionKey', () => 'testKey')
    def('expirationTime', () => 12535352525)
    def('provision', () => ({
      provisionKey: $provisionKey,
      expirationTime: $expirationTime,
    }))

    def('response', () => ({
      versionCommand: $versionCommandLine,
      provisionKey: $provisionKey,
      expirationTime: $expirationTime,
    }))

    def('subject', () => $subject.getAgentChangeVersionCommand($fog, transaction))

    def('findCommandResponse', () => Promise.resolve($versionCommand))
    def('refreshProvisionResponse', () => Promise.resolve($provision))

    beforeEach(() => {
      $sandbox.stub(ioFogVersionCommandManager, 'findOne').returns($findCommandResponse)
      $sandbox.stub(ioFogProvisionKeyManager, 'updateOrCreate').returns($refreshProvisionResponse)
    })

    it('calls ioFogVersionCommandManager#findOne() with correct args', async () => {
      await $subject
      expect(ioFogVersionCommandManager.findOne).to.have.been.calledWith({
        iofogUuid: $uuid,
      }, transaction)
    })

    context('when ioFogVersionCommandManager#findOne() fails', () => {
      def('findCommandResponse', () => Promise.reject(error))

      it(`fails with ${error}`, () => {
        return expect($subject).to.be.rejectedWith(error)
      })
    })

    context('when ioFogVersionCommandManager#findOne() succeeds', () => {
      it('refreshes provision key via updateOrCreate', async () => {
        await $subject
        expect(ioFogProvisionKeyManager.updateOrCreate).to.have.been.calledOnce
        const [where, payload] = ioFogProvisionKeyManager.updateOrCreate.firstCall.args
        expect(where).to.eql({ iofogUuid: $uuid })
        expect(payload.iofogUuid).to.equal($uuid)
        expect(payload.provisionKey).to.be.a('string').and.not.be.empty
        expect(payload.expirationTime).to.be.a('number')
      })

      it('returns version command and refreshed provision key', () => {
        return expect($subject).to.eventually.eql($response)
      })

      context('when ioFogProvisionKeyManager#updateOrCreate() fails', () => {
        def('refreshProvisionResponse', () => Promise.reject(error))

        it(`fails with ${error}`, () => {
          return expect($subject).to.be.rejectedWith(error)
        })
      })
    })

    context('when semver is set on version command', () => {
      def('semver', () => '3.2.0')
      def('versionCommand', () => ({
        versionCommand: $versionCommandLine,
        semver: $semver,
      }))
      def('response', () => ({
        versionCommand: $versionCommandLine,
        provisionKey: $provisionKey,
        expirationTime: $expirationTime,
        semver: $semver,
      }))

      it('includes semver in response', () => {
        return expect($subject).to.eventually.eql($response)
      })
    })

    context('when semver is null on version command', () => {
      def('versionCommand', () => ({
        versionCommand: $versionCommandLine,
        semver: null,
      }))

      it('omits semver from response', () => {
        return expect($subject).to.eventually.eql($response)
      })
    })
  })

  describe('.getAgentLinkedVolumeMounts()', () => {
    const transaction = {}
    const mount = (fields) => ({ toJSON: () => ({ uuid: `${fields.name}-uuid`, version: 1, ...fields }) })

    def('getVolumeMounts', () => $sandbox.stub().resolves([
      mount({ name: 'creds', secretName: 'creds' }),
      mount({ name: 'settings', configMapName: 'settings' }),
      mount({ name: 'empty', configMapName: 'empty' })
    ]))
    def('fog', () => ({ uuid: 'testUuid', getVolumeMounts: $getVolumeMounts }))
    def('secret', () => ({ type: 'Opaque', data: { key: 'one' } }))
    def('configMap', () => ({ data: { key: 'two' } }))
    def('subject', () => $subject.getAgentLinkedVolumeMounts($fog, transaction))

    beforeEach(() => {
      $sandbox.stub(SecretManager, 'getSecret').resolves($secret)
      $sandbox.stub(ConfigMapManager, 'getConfigMap').resolves($configMap)
      ConfigMapManager.getConfigMap.withArgs('empty').resolves({ data: {} })
    })

    it('reads the list and the content in the same transaction', async () => {
      await $subject
      expect($getVolumeMounts).to.have.been.calledWith(sinon.match({ transaction: sinon.match.same(transaction) }))
      expect(SecretManager.getSecret).to.have.been.calledWith('creds', sinon.match.same(transaction))
      expect(ConfigMapManager.getConfigMap).to.have.been.calledWith('settings', sinon.match.same(transaction))
    })

    it('returns the encoded content', () => {
      return expect($subject).to.eventually.eql([
        { uuid: 'creds-uuid', name: 'creds', version: 1, type: 'secret', data: { key: 'b25l' } },
        { uuid: 'settings-uuid', name: 'settings', version: 1, type: 'configMap', data: { key: 'dHdv' } },
        { uuid: 'empty-uuid', name: 'empty', version: 1, type: 'configMap', data: {} }
      ])
    })

    context('when the secret and a config map do not exist', () => {
      def('secret', () => null)
      def('configMap', () => null)

      it('leaves out their volume mounts', async () => {
        expect((await $subject).map(({ name }) => name)).to.eql(['empty'])
      })
    })
  })

  describe('.getAgentLinkedModels()', () => {
    const transaction = {}

    def('uuid', () => 'testUuid')
    def('getModels', () => $sandbox.stub().resolves([]))
    def('fog', () => ({
      uuid: $uuid,
      getModels: $getModels,
    }))
    def('subject', () => $subject.getAgentLinkedModels($fog, transaction))

    it('returns an empty list when the fog has no linked models', async () => {
      await expect($subject).to.eventually.eql([])
      expect($getModels).to.have.been.calledWith({
        attributes: ['uuid', 'name', 'repo', 'revision', 'files', 'format', 'registryId'],
        joinTableAttributes: [],
        transaction,
      })
    })

    it('maps linked model rows to the wire object', async () => {
      $getModels.resolves([{
        uuid: '3f2c8a1e-2b64-4c0d-9f11-0a1b2c3d4e5f',
        name: 'test-model',
        repo: 'org/repo',
        revision: null,
        registryId: 3,
        files: ['file.gguf'],
        format: 'gguf',
        toJSON () {
          return {
            uuid: this.uuid,
            name: this.name,
            repo: this.repo,
            revision: this.revision,
            registryId: this.registryId,
            files: this.files,
            format: this.format
          }
        }
      }])

      await expect($subject).to.eventually.eql([{
        uuid: '3f2c8a1e-2b64-4c0d-9f11-0a1b2c3d4e5f',
        name: 'test-model',
        repo: 'org/repo',
        revision: '',
        registryId: 3,
        files: ['file.gguf'],
        format: 'gguf'
      }])
    })
  })

  describe('.getAgentLinkedKnowledge()', () => {
    const transaction = {}

    def('uuid', () => 'testUuid')
    def('getKnowledge', () => $sandbox.stub().resolves([]))
    def('fog', () => ({
      uuid: $uuid,
      getKnowledge: $getKnowledge,
    }))
    def('subject', () => $subject.getAgentLinkedKnowledge($fog, transaction))

    it('returns an empty list when the fog has no linked knowledge', async () => {
      await expect($subject).to.eventually.eql([])
      expect($getKnowledge).to.have.been.calledWith({
        attributes: ['uuid', 'name', 'repo', 'revision', 'files', 'format', 'registryId'],
        joinTableAttributes: [],
        transaction,
      })
    })

    it('maps linked knowledge and omits an unset format', async () => {
      $getKnowledge.resolves([
        {
          toJSON () {
            return {
              uuid: '3f2c1111-2222-3333-4444-555566667777',
              name: 'product-docs',
              repo: 'acme/product-manuals',
              revision: null,
              registryId: 3,
              files: '["data/**/*.jsonl"]',
              format: 'jsonl'
            }
          }
        },
        {
          toJSON () {
            return {
              uuid: '',
              name: 'missing-uuid'
            }
          }
        },
        {
          toJSON () {
            return {
              uuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
              name: 'wiki',
              repo: 'acme/wiki',
              revision: 'main',
              registryId: 1,
              files: ['index.md'],
              format: ''
            }
          }
        }
      ])

      await expect($subject).to.eventually.eql([
        {
          uuid: '3f2c1111-2222-3333-4444-555566667777',
          name: 'product-docs',
          repo: 'acme/product-manuals',
          revision: '',
          registryId: 3,
          files: ['data/**/*.jsonl'],
          format: 'jsonl'
        },
        {
          uuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
          name: 'wiki',
          repo: 'acme/wiki',
          revision: 'main',
          registryId: 1,
          files: ['index.md']
        }
      ])
    })
  })

  describe('.getAgentLinkedRuntimeClasses()', () => {
    const transaction = {}

    def('uuid', () => 'testUuid')
    def('getRuntimeClassLinks', () => $sandbox.stub().resolves([]))
    def('fog', () => ({
      uuid: $uuid,
      getRuntimeClassLinks: $getRuntimeClassLinks,
    }))
    def('subject', () => $subject.getAgentLinkedRuntimeClasses($fog, transaction))

    it('returns an empty list when the fog has no linked runtime classes', async () => {
      await expect($subject).to.eventually.eql([])
      expect($getRuntimeClassLinks).to.have.been.calledWith({
        attributes: ['name', 'handler'],
        joinTableAttributes: [],
        transaction,
      })
    })

    it('maps linked runtime class rows to the wire object', async () => {
      $getRuntimeClassLinks.resolves([{
        name: 'spin',
        handler: 'spin',
        toJSON () {
          return {
            name: this.name,
            handler: this.handler
          }
        }
      }])

      await expect($subject).to.eventually.eql([{
        name: 'spin',
        handler: 'spin'
      }])
    })
  })

  describe('.updateAgentStatus() additive fields', () => {
    const transaction = {}
    const microserviceStatus = '[{"id":"testUuid","containerId":"ctr-1","status":"RUNNING","podId":"pod-1"}]'
    const agentStatus = {
      daemonStatus: 'RUNNING',
      daemonOperatingDuration: 25,
      daemonLastStart: 1,
      warningMessage: '',
      memoryUsage: 1,
      diskUsage: 1,
      cpuUsage: 1,
      memoryViolation: false,
      diskViolation: false,
      cpuViolation: false,
      systemAvailableDisk: 1,
      systemAvailableMemory: 1,
      systemTotalCpu: 1,
      repositoryCount: 0,
      repositoryStatus: '[]',
      systemTime: 1,
      lastStatusTime: 1,
      ipAddress: '127.0.0.1',
      ipAddressExternal: '127.0.0.1',
      lastCommandTime: 1,
      tunnelStatus: '{}',
      version: '1.1.0',
      isReadyToUpgrade: false,
      isReadyToRollback: false,
      gpsStatus: 'OK',
      microserviceStatus,
      runtimeClasses: [{ name: 'spin', handler: 'spin', source: 'managed' }],
      availableCdiDevices: ['nvidia.com/gpu=0'],
      modelStatus: '[]',
      activeModels: 2,
      modelLastUpdate: 1710000000,
    }

    def('uuid', () => 'testUuid')
    def('fog', () => ({ uuid: $uuid }))
    def('subject', () => $subject.updateAgentStatus(agentStatus, $fog, transaction))

    beforeEach(() => {
      $sandbox.stub(logger, 'warn')
      $sandbox.stub(Validator, 'validate').resolves(true)
      $sandbox.spy(AppHelper, 'deleteUndefinedFields')
      $sandbox.stub(ioFogManager, 'findOne').resolves({ warningMessage: '' })
      $sandbox.stub(FogPlatformStatusManager, 'getParsedStatus').resolves(null)
      $sandbox.stub(ioFogManager, 'update').resolves()
      $sandbox.stub(MicroserviceStatusManager, 'update').resolves()
      $sandbox.stub(MicroserviceService, 'deleteNotRunningMicroservices').resolves()
      $sandbox.stub(MicroserviceManager, 'findOne').resolves({ iofogUuid: $uuid })
      $sandbox.stub(MicroserviceManager, 'findAll').resolves([])
    })

    it('persists additive fog status fields and microservice podId', async () => {
      await $subject
      expect(ioFogManager.update).to.have.been.calledWith(
        { uuid: $uuid },
        sinon.match({
          runtimeClasses: JSON.stringify(agentStatus.runtimeClasses),
          availableCdiDevices: JSON.stringify(agentStatus.availableCdiDevices),
          modelStatus: '[]',
          activeModels: 2,
          modelLastUpdate: 1710000000,
        }),
        transaction
      )
      expect(MicroserviceStatusManager.update).to.have.been.calledWith(
        { microserviceUuid: 'testUuid' },
        sinon.match({ podId: 'pod-1', containerId: 'ctr-1' }),
        transaction
      )
    })

    it('persists host capacity and OS identity from agent status', async () => {
      const status = {
        ...agentStatus,
        systemCpus: 8,
        systemTotalMemory: 17179869184,
        systemTotalDisk: 494384795648,
        systemOs: 'linux',
        systemOsVersion: 'Ubuntu 22.04',
        systemKernelVersion: '6.8.0-45-generic'
      }
      await AgentService.updateAgentStatus(status, $fog, transaction)
      expect(ioFogManager.update).to.have.been.calledWith(
        { uuid: $uuid },
        sinon.match({
          systemCpus: 8,
          systemTotalMemory: 17179869184,
          systemTotalDisk: 494384795648,
          systemOs: 'linux',
          systemOsVersion: 'Ubuntu 22.04',
          systemKernelVersion: '6.8.0-45-generic'
        }),
        transaction
      )
    })

    it('stringifies a knowledge status array and keeps explicit zeros', async () => {
      const status = {
        ...agentStatus,
        knowledgeStatus: [{ name: 'product-docs', state: 'Ready', source: 'managed' }],
        activeKnowledge: 0,
        knowledgeLastUpdate: 1710000000000
      }
      await AgentService.updateAgentStatus(status, $fog, transaction)
      expect(ioFogManager.update).to.have.been.calledWith(
        { uuid: $uuid },
        sinon.match({
          knowledgeStatus: JSON.stringify(status.knowledgeStatus),
          activeKnowledge: 0,
          knowledgeLastUpdate: 1710000000000
        }),
        transaction
      )
    })

    it('leaves stored knowledge status unchanged when the keys are omitted', async () => {
      await $subject
      const update = ioFogManager.update.firstCall.args[1]
      expect(update).to.not.have.property('knowledgeStatus')
      expect(update).to.not.have.property('activeKnowledge')
      expect(update).to.not.have.property('knowledgeLastUpdate')
    })

    it('stores the managed knowledge count separately from the status list length', async () => {
      const status = {
        ...agentStatus,
        knowledgeStatus: [
          { name: 'product-docs', source: 'managed', uuid: '3f2c1111-2222-3333-4444-555566667777' },
          { name: 'local-notes', source: 'local' }
        ],
        activeKnowledge: 1,
        knowledgeLastUpdate: 1710000000000
      }
      await AgentService.updateAgentStatus(status, $fog, transaction)
      const update = ioFogManager.update.firstCall.args[1]
      expect(update.knowledgeStatus).to.equal(JSON.stringify(status.knowledgeStatus))
      expect(update.activeKnowledge).to.equal(1)
      expect(JSON.parse(update.knowledgeStatus)).to.have.length(2)
      expect(update.activeKnowledge).to.not.equal(JSON.parse(update.knowledgeStatus).length)
    })

    it('ignores unknown status fields', async () => {
      const status = {
        ...agentStatus,
        knowledgeStatus: '[]',
        activeKnowledge: 0,
        knowledgeLastUpdate: 0,
        futureKnowledgeHint: 'ignore-me'
      }
      await AgentService.updateAgentStatus(status, $fog, transaction)
      const update = ioFogManager.update.firstCall.args[1]
      expect(update).to.not.have.property('futureKnowledgeHint')
      expect(update.knowledgeStatus).to.equal('[]')
      expect(update.modelLastUpdate).to.equal(1710000000)
    })
  })

  describe('agent status schema', () => {
    it('accepts a knowledge status string, an array, and omitted keys', async () => {
      await expect(Validator.validate({
        knowledgeStatus: '[]',
        activeKnowledge: 0,
        knowledgeLastUpdate: 0
      }, Validator.schemas.updateAgentStatus)).to.be.fulfilled

      await expect(Validator.validate({
        knowledgeStatus: [{ name: 'product-docs' }]
      }, Validator.schemas.updateAgentStatus)).to.be.fulfilled

      await expect(Validator.validate({
        daemonStatus: 'RUNNING'
      }, Validator.schemas.updateAgentStatus)).to.be.fulfilled

      await expect(Validator.validate({
        modelLastUpdate: 1710000000000,
        knowledgeLastUpdate: 1710000000000,
        unexpectedStatusExtra: true
      }, Validator.schemas.updateAgentStatus)).to.be.fulfilled
    })

    it('rejects a negative managed knowledge count', async () => {
      await expect(Validator.validate({
        activeKnowledge: -1
      }, Validator.schemas.updateAgentStatus)).to.be.rejected
    })
  })

  describe('.updateAgentStatus() observed runtime', () => {
    const transaction = {}
    const receiptTime = 1700000000000
    const fogUuid = 'fog-1'
    const reportedUuid = 'ms-reported'
    const omittedUuid = 'ms-omitted'

    function buildAgentStatus (microserviceStatusItems, extra = {}) {
      return {
        daemonStatus: 'RUNNING',
        daemonOperatingDuration: 25,
        daemonLastStart: 1,
        warningMessage: '',
        memoryUsage: 1,
        diskUsage: 1,
        cpuUsage: 1,
        memoryViolation: false,
        diskViolation: false,
        cpuViolation: false,
        systemAvailableDisk: 1,
        systemAvailableMemory: 1,
        systemTotalCpu: 1,
        repositoryCount: 0,
        repositoryStatus: '[]',
        systemTime: 1,
        lastStatusTime: 1,
        ipAddress: '127.0.0.1',
        ipAddressExternal: '127.0.0.1',
        lastCommandTime: 1,
        tunnelStatus: '{}',
        version: '1.1.0',
        isReadyToUpgrade: false,
        isReadyToRollback: false,
        gpsStatus: 'OK',
        microserviceStatus: JSON.stringify(microserviceStatusItems),
        ...extra,
      }
    }

    beforeEach(() => {
      $sandbox.useFakeTimers({ now: receiptTime, toFake: ['Date'] })
      $sandbox.stub(logger, 'warn')
      $sandbox.stub(Validator, 'validate').resolves(true)
      $sandbox.stub(ioFogManager, 'findOne').resolves({ warningMessage: '' })
      $sandbox.stub(FogPlatformStatusManager, 'getParsedStatus').resolves(null)
      $sandbox.stub(ioFogManager, 'update').resolves()
      $sandbox.stub(MicroserviceStatusManager, 'update').resolves()
      $sandbox.stub(MicroserviceExecStatusManager, 'update').resolves()
      $sandbox.stub(MicroserviceService, 'deleteNotRunningMicroservices').resolves()
      $sandbox.stub(ApplicationManager, 'findAll').resolves([])
    })

    it('stamps fog lastStatusTime with Controller receipt time', async () => {
      $sandbox.stub(MicroserviceManager, 'findOne').resolves({ iofogUuid: fogUuid })
      $sandbox.stub(MicroserviceManager, 'findAll').resolves([])

      await AgentService.updateAgentStatus(
        buildAgentStatus([{ id: reportedUuid, status: 'RUNNING', cpuUsage: 1 }]),
        { uuid: fogUuid },
        transaction
      )

      expect(ioFogManager.update).to.have.been.calledWith(
        { uuid: fogUuid },
        sinon.match({ lastStatusTime: receiptTime }),
        transaction
      )
      expect(ioFogManager.update.firstCall.args[1].lastStatusTime).to.not.equal(1)
    })

    it('stamps fog lastStatusTime with Controller receipt time when the agent sends 0', async () => {
      $sandbox.stub(MicroserviceManager, 'findOne').resolves({ iofogUuid: fogUuid })
      $sandbox.stub(MicroserviceManager, 'findAll').resolves([])

      await AgentService.updateAgentStatus(
        buildAgentStatus([{ id: reportedUuid, status: 'RUNNING', cpuUsage: 1 }], { lastStatusTime: 0 }),
        { uuid: fogUuid },
        transaction
      )

      expect(ioFogManager.update.firstCall.args[1].lastStatusTime).to.equal(receiptTime)
    })

    it('stamps fog lastStatusTime with Controller receipt time when the agent clock is hours behind', async () => {
      $sandbox.stub(MicroserviceManager, 'findOne').resolves({ iofogUuid: fogUuid })
      $sandbox.stub(MicroserviceManager, 'findAll').resolves([])

      await AgentService.updateAgentStatus(
        buildAgentStatus(
          [{ id: reportedUuid, status: 'RUNNING', cpuUsage: 1 }],
          { lastStatusTime: receiptTime - (6 * 60 * 60 * 1000) }
        ),
        { uuid: fogUuid },
        transaction
      )

      expect(ioFogManager.update.firstCall.args[1].lastStatusTime).to.equal(receiptTime)
    })

    it('stores STOPPED meters as 0 when the agent omits cpu/memory', async () => {
      $sandbox.stub(MicroserviceManager, 'findOne').resolves({ iofogUuid: fogUuid })
      $sandbox.stub(MicroserviceManager, 'findAll').resolves([])

      await AgentService.updateAgentStatus(
        buildAgentStatus([{ id: reportedUuid, status: 'STOPPED', containerId: 'ctr-stop' }]),
        { uuid: fogUuid },
        transaction
      )

      expect(MicroserviceStatusManager.update).to.have.been.calledWith(
        { microserviceUuid: reportedUuid },
        sinon.match({
          status: 'STOPPED',
          cpuUsage: 0,
          memoryUsage: 0,
          startTime: 0,
          operatingDuration: 0,
          containerId: 'ctr-stop',
        }),
        transaction
      )
    })

    it('stores STOPPED leftover cpu as 0', async () => {
      $sandbox.stub(MicroserviceManager, 'findOne').resolves({ iofogUuid: fogUuid })
      $sandbox.stub(MicroserviceManager, 'findAll').resolves([])

      await AgentService.updateAgentStatus(
        buildAgentStatus([{ id: reportedUuid, status: 'STOPPED', cpuUsage: 12.5, memoryUsage: 64 }]),
        { uuid: fogUuid },
        transaction
      )

      expect(MicroserviceStatusManager.update).to.have.been.calledWith(
        { microserviceUuid: reportedUuid },
        sinon.match({ status: 'STOPPED', cpuUsage: 0, memoryUsage: 0 }),
        transaction
      )
    })

    it('stores RUNNING cpu 12.5', async () => {
      $sandbox.stub(MicroserviceManager, 'findOne').resolves({ iofogUuid: fogUuid })
      $sandbox.stub(MicroserviceManager, 'findAll').resolves([])

      await AgentService.updateAgentStatus(
        buildAgentStatus([{ id: reportedUuid, status: 'RUNNING', cpuUsage: 12.5, memoryUsage: 64 }]),
        { uuid: fogUuid },
        transaction
      )

      expect(MicroserviceStatusManager.update).to.have.been.calledWith(
        { microserviceUuid: reportedUuid },
        sinon.match({ status: 'RUNNING', cpuUsage: 12.5, memoryUsage: 64 }),
        transaction
      )
    })

    it('stores lastError, lastErrorAt, and restartCount from the agent', async () => {
      $sandbox.stub(MicroserviceManager, 'findOne').resolves({ iofogUuid: fogUuid })
      $sandbox.stub(MicroserviceManager, 'findAll').resolves([])

      await AgentService.updateAgentStatus(
        buildAgentStatus([{
          id: reportedUuid,
          status: 'RUNNING',
          cpuUsage: 1,
          errorMessage: '',
          lastError: 'exitCode=1 oomKilled=false error=config missing',
          lastErrorAt: 1726660000123,
          restartCount: 4
        }]),
        { uuid: fogUuid },
        transaction
      )

      expect(MicroserviceStatusManager.update).to.have.been.calledWith(
        { microserviceUuid: reportedUuid },
        sinon.match({
          lastError: 'exitCode=1 oomKilled=false error=config missing',
          lastErrorAt: 1726660000123,
          restartCount: 4
        }),
        transaction
      )
    })

    it('stores restartCount 0 when lastError is present and restartCount is omitted', async () => {
      $sandbox.stub(MicroserviceManager, 'findOne').resolves({ iofogUuid: fogUuid })
      $sandbox.stub(MicroserviceManager, 'findAll').resolves([])

      await AgentService.updateAgentStatus(
        buildAgentStatus([{
          id: reportedUuid,
          status: 'STARTING',
          lastError: 'exitCode=1 oomKilled=false',
          lastErrorAt: 1726660000123
        }]),
        { uuid: fogUuid },
        transaction
      )

      const patch = MicroserviceStatusManager.update.firstCall.args[1]
      expect(patch.lastError).to.equal('exitCode=1 oomKilled=false')
      expect(patch.lastErrorAt).to.equal(1726660000123)
      expect(patch.restartCount).to.equal(0)
    })

    it('does not write last crash fields when the agent omits all extras', async () => {
      $sandbox.stub(MicroserviceManager, 'findOne').resolves({ iofogUuid: fogUuid })
      $sandbox.stub(MicroserviceManager, 'findAll').resolves([])

      await AgentService.updateAgentStatus(
        buildAgentStatus([{ id: reportedUuid, status: 'RUNNING', cpuUsage: 1 }]),
        { uuid: fogUuid },
        transaction
      )

      const patch = MicroserviceStatusManager.update.firstCall.args[1]
      expect(patch).to.not.have.property('lastError')
      expect(patch).to.not.have.property('lastErrorAt')
      expect(patch).to.not.have.property('restartCount')
    })

    it('does not fail the PUT when extras are malformed', async () => {
      $sandbox.stub(MicroserviceManager, 'findOne').resolves({ iofogUuid: fogUuid })
      $sandbox.stub(MicroserviceManager, 'findAll').resolves([])

      await AgentService.updateAgentStatus(
        buildAgentStatus([{
          id: reportedUuid,
          status: 'RUNNING',
          cpuUsage: 1,
          lastError: { nested: true },
          lastErrorAt: 'bogus',
          restartCount: 'n/a'
        }]),
        { uuid: fogUuid },
        transaction
      )

      expect(MicroserviceStatusManager.update).to.have.been.calledOnce
      const patch = MicroserviceStatusManager.update.firstCall.args[1]
      expect(patch).to.not.have.property('lastError')
      expect(patch.status).to.equal('RUNNING')
    })

    it('stores imagePullStatus failed while the previous container is still running', async () => {
      $sandbox.stub(MicroserviceManager, 'findOne').resolves({ iofogUuid: fogUuid })
      $sandbox.stub(MicroserviceManager, 'findAll').resolves([])

      await AgentService.updateAgentStatus(
        buildAgentStatus([{
          id: reportedUuid,
          status: 'RUNNING',
          containerId: 'd8ed513372a8',
          errorMessage: 'unable to pull docker.io/library/nginx:edgelet-pull-miss-absent: failed to pull image',
          imagePullStatus: 'failed'
        }]),
        { uuid: fogUuid },
        transaction
      )

      expect(MicroserviceStatusManager.update).to.have.been.calledWith(
        { microserviceUuid: reportedUuid },
        sinon.match({
          status: 'RUNNING',
          containerId: 'd8ed513372a8',
          errorMessage: 'unable to pull docker.io/library/nginx:edgelet-pull-miss-absent: failed to pull image',
          imagePullStatus: 'failed'
        }),
        transaction
      )
    })

    it('stores imagePullStatus failed when the workload has never started', async () => {
      $sandbox.stub(MicroserviceManager, 'findOne').resolves({ iofogUuid: fogUuid })
      $sandbox.stub(MicroserviceManager, 'findAll').resolves([])

      await AgentService.updateAgentStatus(
        buildAgentStatus([{
          id: reportedUuid,
          status: 'QUEUED',
          errorMessage: 'unable to pull docker.io/library/alpine:edgelet-pull-miss-missing',
          imagePullStatus: 'failed'
        }]),
        { uuid: fogUuid },
        transaction
      )

      const patch = MicroserviceStatusManager.update.firstCall.args[1]
      expect(patch.status).to.equal('QUEUED')
      expect(patch.imagePullStatus).to.equal('failed')
      expect(patch).to.not.have.property('containerId')
    })

    it('clears imagePullStatus when the key is omitted and errorMessage is empty', async () => {
      $sandbox.stub(MicroserviceManager, 'findOne').resolves({ iofogUuid: fogUuid })
      $sandbox.stub(MicroserviceManager, 'findAll').resolves([])

      await AgentService.updateAgentStatus(
        buildAgentStatus([{
          id: reportedUuid,
          status: 'RUNNING',
          containerId: 'd8ed513372a8',
          errorMessage: ''
        }]),
        { uuid: fogUuid },
        transaction
      )

      expect(MicroserviceStatusManager.update.firstCall.args[1].imagePullStatus).to.equal('')
    })

    it('keeps the stored imagePullStatus when a retry omits the key and errorMessage is still set', async () => {
      $sandbox.stub(MicroserviceManager, 'findOne').resolves({ iofogUuid: fogUuid })
      $sandbox.stub(MicroserviceManager, 'findAll').resolves([])

      await AgentService.updateAgentStatus(
        buildAgentStatus([{
          id: reportedUuid,
          status: 'RUNNING',
          containerId: 'd8ed513372a8',
          errorMessage: 'unable to pull docker.io/library/nginx:edgelet-pull-miss-absent: failed to pull image'
        }]),
        { uuid: fogUuid },
        transaction
      )

      expect(MicroserviceStatusManager.update.firstCall.args[1]).to.not.have.property('imagePullStatus')
    })

    it('treats omitted RUNNING cpu as 0 for this sample', async () => {
      $sandbox.stub(MicroserviceManager, 'findOne').resolves({ iofogUuid: fogUuid })
      $sandbox.stub(MicroserviceManager, 'findAll').resolves([])

      await AgentService.updateAgentStatus(
        buildAgentStatus([{ id: reportedUuid, status: 'RUNNING' }]),
        { uuid: fogUuid },
        transaction
      )

      expect(MicroserviceStatusManager.update).to.have.been.calledWith(
        { microserviceUuid: reportedUuid },
        sinon.match({ status: 'RUNNING', cpuUsage: 0, memoryUsage: 0 }),
        transaction
      )
    })

    it('marks an omitted desired-active microservice UNKNOWN with zeros', async () => {
      $sandbox.stub(MicroserviceManager, 'findOne').resolves({ iofogUuid: fogUuid })
      $sandbox.stub(MicroserviceManager, 'findAll').resolves([{
        uuid: omittedUuid,
        iofogUuid: fogUuid,
        isActivated: true,
        applicationId: 7,
      }])
      ApplicationManager.findAll.resolves([{ id: 7, isActivated: true }])

      await AgentService.updateAgentStatus(
        buildAgentStatus([{ id: reportedUuid, status: 'RUNNING', cpuUsage: 1 }]),
        { uuid: fogUuid },
        transaction
      )

      expect(MicroserviceStatusManager.update).to.have.been.calledWith(
        { microserviceUuid: [omittedUuid] },
        sinon.match({
          status: microserviceState.UNKNOWN,
          cpuUsage: 0,
          memoryUsage: 0,
          startTime: 0,
          operatingDuration: 0,
        }),
        transaction
      )
      expect(MicroserviceExecStatusManager.update).to.have.been.calledWith(
        { microserviceUuid: [omittedUuid] },
        sinon.match({ status: 'INACTIVE', execSessionId: '' }),
        transaction
      )
    })

    it('marks an omitted desired-inactive microservice STOPPED with zeros', async () => {
      $sandbox.stub(MicroserviceManager, 'findOne').resolves({ iofogUuid: fogUuid })
      $sandbox.stub(MicroserviceManager, 'findAll').resolves([{
        uuid: omittedUuid,
        iofogUuid: fogUuid,
        isActivated: true,
        applicationId: 7,
      }])
      ApplicationManager.findAll.resolves([{ id: 7, isActivated: false }])

      await AgentService.updateAgentStatus(
        buildAgentStatus([{ id: reportedUuid, status: 'RUNNING', cpuUsage: 1 }]),
        { uuid: fogUuid },
        transaction
      )

      expect(MicroserviceStatusManager.update).to.have.been.calledWith(
        { microserviceUuid: [omittedUuid] },
        sinon.match({
          status: microserviceState.STOPPED,
          cpuUsage: 0,
          memoryUsage: 0,
        }),
        transaction
      )
      expect(MicroserviceExecStatusManager.update).to.have.been.calledWith(
        { microserviceUuid: [omittedUuid] },
        sinon.match({ status: 'INACTIVE', execSessionId: '' }),
        transaction
      )
    })

    it('marks an omitted microservice STOPPED when the microservice itself is inactive', async () => {
      $sandbox.stub(MicroserviceManager, 'findOne').resolves({ iofogUuid: fogUuid })
      $sandbox.stub(MicroserviceManager, 'findAll').resolves([{
        uuid: omittedUuid,
        iofogUuid: fogUuid,
        isActivated: false,
        applicationId: 7,
      }])
      ApplicationManager.findAll.resolves([{ id: 7, isActivated: true }])

      await AgentService.updateAgentStatus(
        buildAgentStatus([]),
        { uuid: fogUuid },
        transaction
      )

      expect(MicroserviceStatusManager.update).to.have.been.calledWith(
        { microserviceUuid: [omittedUuid] },
        sinon.match({ status: microserviceState.STOPPED, cpuUsage: 0 }),
        transaction
      )
    })
  })

  describe('.deleteNode()', () => {
    const transaction = {}
    const error = 'Error!'

    def('uuid', () => 'testUuid')

    def('fog', () => ({
      uuid: $uuid,
    }))

    def('subject', () => $subject.deleteNode($fog, transaction))

    def('deleteResponse', () => Promise.resolve())

    beforeEach(() => {
      $sandbox.stub(ioFogManager, 'delete').returns($deleteResponse)
      $sandbox.stub(NatsInstanceManager, 'findByFog').resolves(null)
      $sandbox.stub(ReconcileOutboxManager, 'enqueueNatsPeerRemoval').resolves()
    })

    it('queues the JetStream peer removal only for an agent that runs a NATS server', async () => {
      const fog = { uuid: $uuid, name: 'edge-1' }
      await AgentService.deleteNode(fog, transaction)
      NatsInstanceManager.findByFog.resolves({ isLeaf: true })
      await AgentService.deleteNode(fog, transaction)
      expect(ReconcileOutboxManager.enqueueNatsPeerRemoval).to.not.have.been.called

      NatsInstanceManager.findByFog.resolves({ isLeaf: false })
      await AgentService.deleteNode(fog, transaction)
      expect(ReconcileOutboxManager.enqueueNatsPeerRemoval).to.have.been.calledOnceWith({ serverName: 'edge-1', fogUuid: $uuid }, transaction)
    })

    it('calls ioFogManager#delete() with correct args', async () => {
      await $subject
      expect(ioFogManager.delete).to.have.been.calledWith({
        uuid: $uuid,
      }, transaction)
    })

    context('when ioFogManager#delete() fails', () => {
      def('deleteResponse', () => Promise.reject(error))

      it(`fails with ${error}`, () => {
        return expect($subject).to.be.rejectedWith(error)
      })
    })

    context('when ioFogManager#delete() succeeds', () => {
      it(`succeeds`, () => {
        return expect($subject).to.eventually.equal(undefined)
      })
    })
  })

  describe('.getControllerCA()', () => {
    const fs = require('fs')
    const transaction = {}
    const fog = { uuid: 'test-fog-uuid' }

    def('subject', () => $subject.getControllerCA(fog, transaction))

    context('when listener TLS intermediate cert is configured via TLS_PATH_*', () => {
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

      it('returns base64-encoded controller CA', async () => {
        const expectedCaCert = fs.readFileSync(path.join(certDir, 'ca.crt')).toString('base64')
        await expect($subject).to.eventually.equal(expectedCaCert)
      })
    })

    context('when controller is in dev mode', () => {
      beforeEach(() => {
        $sandbox.stub(config, 'getBoolean').callsFake((key, defaultValue = false) => {
          if (key === 'server.devMode') {
            return true
          }
          return defaultValue
        })
      })

      it('rejects with ValidationError', () => {
        return expect($subject).to.be.rejectedWith(Errors.ValidationError)
      })
    })
  })

})
