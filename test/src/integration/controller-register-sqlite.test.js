'use strict'

/**
 * Registration of the controller microservice by its agent, against a real SQLite database.
 *
 * Skipped in default `npm test` unless RUN_INTEGRATION=1 (full DB migrate + init).
 *
 *   RUN_INTEGRATION=1 npm run test:integration:controller-register
 */

const { expect } = require('chai')

describe('controller register sqlite integration', function () {
  this.timeout(60000)

  const uuid = 'controller-register-uuid'

  let harness
  let runTx
  let fogUuid

  before(function () {
    if (process.env.RUN_INTEGRATION !== '1') {
      this.skip()
    }
  })

  before(async function () {
    const { createFirstFogSqliteHarness } = require('../../support/first-fog-sqlite-harness')
    harness = await createFirstFogSqliteHarness()

    const { runInTransaction, PRIORITY_INTERACTIVE } = require('../../../src/helpers/transaction-runner')
    runTx = (fn) => runInTransaction(fn, { priority: PRIORITY_INTERACTIVE, label: 'integration.controllerRegister' })

    const fog = await runTx((transaction) => require('../../../src/services/iofog-service').createFogEndPoint({
      name: 'system-register',
      host: '127.0.0.1',
      archId: 1,
      containerEngine: 'edgelet',
      isSystem: true
    }, false, transaction))
    fogUuid = fog.uuid
  })

  after(async function () {
    if (harness) {
      await harness.teardown()
    }
  })

  const loadFog = (transaction) =>
    require('../../../src/data/managers/iofog-manager').findOne({ uuid: fogUuid }, transaction)

  const register = (image, external = 51121) => runTx(async (transaction) =>
    require('../../../src/services/controller-ms-service').registerControllerMicroservice({
      uuid,
      name: 'controller',
      schedule: 0,
      images: [{ containerImage: image, archId: 1 }],
      registryId: 1,
      ports: [{ internal: 51121, external, protocol: 'tcp' }, { internal: 8008, external: 80, protocol: 'tcp' }],
      volumeMappings: [{ hostDestination: 'controller-db', containerDestination: '/db', accessMode: 'rw', type: 'volume' }],
      env: [{ key: 'CONTROL_PLANE', value: 'Remote' }]
    }, await loadFog(transaction), transaction))

  /** Reads the list as the agent does, which also clears the rebuild flags. */
  const agentPoll = () => runTx(async (transaction) => {
    const AgentService = require('../../../src/services/agent-service')
    const { microservices } = await AgentService.getAgentMicroservices(await loadFog(transaction), transaction)
    return microservices.find((microservice) => microservice.uuid === uuid)
  })

  const changeImage = (image) => runTx((transaction) =>
    require('../../../src/services/microservices-service').updateSystemMicroserviceEndPoint(
      uuid, { images: [{ containerImage: image, archId: 1 }] }, false, transaction
    ))

  const externalPorts = (microservice) => microservice.portMappings.map((it) => it.portExternal).sort((a, b) => a - b)

  beforeEach(async function () {
    await register('controller:1')
    await agentPoll()
  })

  it('takes a new image with the same ports and does not ask the agent to recreate the container', async function () {
    await register('controller:2')
    const microservice = await agentPoll()
    expect(microservice.imageId).to.equal('controller:2')
    expect(microservice.rebuild).to.equal(false)
    expect(externalPorts(microservice)).to.deep.equal([80, 51121])
  })

  it('takes a changed port', async function () {
    await register('controller:1', 51122)
    expect(externalPorts(await agentPoll())).to.deep.equal([80, 51122])
  })

  it('refuses a port of another microservice and keeps what is stored', async function () {
    const MicroservicePortManager = require('../../../src/data/managers/microservice-port-manager')
    const MicroserviceManager = require('../../../src/data/managers/microservice-manager')
    const CatalogItemImageManager = require('../../../src/data/managers/catalog-item-image-manager')
    const other = await runTx(async (transaction) => {
      const { applicationId } = await MicroserviceManager.findOne({ uuid }, transaction)
      const microservice = await MicroserviceManager.create({
        uuid: 'other-uuid', name: 'other', iofogUuid: fogUuid, applicationId, registryId: 1
      }, transaction)
      await CatalogItemImageManager.create({
        containerImage: 'nginx:1', archId: 1, microserviceUuid: microservice.uuid
      }, transaction)
      await MicroservicePortManager.create({
        portInternal: 1, portExternal: 51999, isUdp: false, microserviceUuid: microservice.uuid
      }, transaction)
      return microservice
    })
    try {
      let error
      await register('controller:3', 51999).catch((err) => { error = err })
      expect(error).to.have.property('message', 'Port \'51999\' is not available')
      const microservice = await agentPoll()
      expect(microservice.imageId).to.equal('controller:1')
      expect(externalPorts(microservice)).to.deep.equal([80, 51121])
    } finally {
      await runTx((transaction) => MicroserviceManager.delete({ uuid: other.uuid }, transaction))
    }
  })

  it('hands an image that was changed here to the agent, with a rebuild', async function () {
    await changeImage('controller:4')
    const microservice = await agentPoll()
    expect(microservice.imageId).to.equal('controller:4')
    expect(microservice.rebuild).to.equal(true)
  })

  it('keeps a rebuild that the agent has not read yet', async function () {
    await changeImage('controller:4')
    await register('controller:4')
    expect((await agentPoll()).rebuild).to.equal(true)
  })
})
