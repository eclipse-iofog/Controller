'use strict'

const { expect } = require('chai')
const Sequelize = require('sequelize')
const sinon = require('sinon')

const config = require('../../../src/config')
const ArchitectureManager = require('../../../src/data/managers/architecture-manager')
const CatalogItemManager = require('../../../src/data/managers/catalog-item-manager')
const CatalogItemImageManager = require('../../../src/data/managers/catalog-item-image-manager')
const ClusterControllerManager = require('../../../src/data/managers/cluster-controller-manager')
const ReconcileOutboxManager = require('../../../src/data/managers/reconcile-outbox-manager')
const defineCatalogItemImage = require('../../../src/data/models/catalogitemimage')
const defineClusterController = require('../../../src/data/models/cluster-controller')
const ClusterControllerService = require('../../../src/services/cluster-controller-service')
const { syncSystemImages } = require('../../../src/services/system-image-service')

const NATS_ITEM_ID = 3
const ARCHITECTURE_IDS = [0, 1, 2]

describe('system images during a rollout, on sqlite', () => {
  const sandbox = sinon.createSandbox()
  const transaction = null
  let sequelize
  let Image
  let Controller
  let originalHost
  let nats

  // Each start or check runs as the given controller, with its own configuration
  const runAs = async ({ host, image }, action) => {
    process.env.CONTROLLER_HOST = host
    nats = { 1: image, 2: image }
    await ClusterControllerService.initializeControllerUuid(transaction)
    await action()
  }
  const start = (controller) => runAs(controller, () => syncSystemImages(transaction))
  const check = start
  const stop = (controller) => runAs(controller, () => ClusterControllerService.deactivateCurrentController(transaction))

  const catalogImages = async () => {
    const rows = await Image.findAll({ order: [['archId', 'ASC']] })
    return rows.map((row) => row.containerImage)
  }

  beforeEach(async () => {
    originalHost = process.env.CONTROLLER_HOST
    sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    Image = defineCatalogItemImage(sequelize, Sequelize.DataTypes)
    Controller = defineClusterController(sequelize, Sequelize.DataTypes)
    await sequelize.sync()
    await Image.bulkCreate([
      { catalogItemId: NATS_ITEM_ID, archId: 1, containerImage: 'nats:old' },
      { catalogItemId: NATS_ITEM_ID, archId: 2, containerImage: 'nats:old' }
    ])

    sandbox.stub(CatalogItemImageManager, 'getEntity').returns(Image)
    sandbox.stub(ClusterControllerManager, 'getEntity').returns(Controller)
    sandbox.stub(ArchitectureManager, 'findAll').resolves(ARCHITECTURE_IDS.map((id) => ({ id })))
    sandbox.stub(CatalogItemManager, 'findOne').callsFake(async ({ name }) => name === 'NATS' ? { id: NATS_ITEM_ID } : null)
    sandbox.stub(ReconcileOutboxManager, 'enqueueAgentPropagation').resolves()
    sandbox.spy(CatalogItemImageManager, 'update')
    const get = config.get.bind(config)
    sandbox.stub(config, 'get').callsFake((key, defaultValue) => key === 'systemImages.nats' ? nats : get(key, defaultValue))
  })

  afterEach(async () => {
    sandbox.restore()
    if (originalHost === undefined) {
      delete process.env.CONTROLLER_HOST
    } else {
      process.env.CONTROLLER_HOST = originalHost
    }
    await sequelize.close()
  })

  const running = { host: 'pod-a', image: 'nats:good' }
  const rollout = { host: 'pod-b', image: 'nats:bad' }

  it('writes the images of the only controller and tells the agents', async () => {
    await start(running)

    expect(await catalogImages()).to.eql(['nats:good', 'nats:good'])
    expect(ReconcileOutboxManager.enqueueAgentPropagation).to.have.been.calledOnceWith({
      scope: 'catalog',
      reason: 'images_updated',
      catalogItemId: NATS_ITEM_ID,
      actions: ['rebuild', 'notify_microservices']
    }, transaction)
  })

  it('keeps the images of the running controller when a rollout is undone', async () => {
    await start(running)
    ReconcileOutboxManager.enqueueAgentPropagation.resetHistory()

    await start(rollout)
    expect(await catalogImages()).to.eql(['nats:good', 'nats:good'])

    await stop(rollout)
    await check(running)
    expect(await catalogImages()).to.eql(['nats:good', 'nats:good'])
    expect(ReconcileOutboxManager.enqueueAgentPropagation).to.have.callCount(0)
  })

  it('writes the images of the new controller once the old one has stopped', async () => {
    await start(running)
    await start(rollout)
    await stop(running)
    await check(rollout)

    expect(await catalogImages()).to.eql(['nats:bad', 'nats:bad'])
  })

  it('corrects wrong images and tells the agents once', async () => {
    await start(running)
    ReconcileOutboxManager.enqueueAgentPropagation.resetHistory()
    CatalogItemImageManager.update.resetHistory()
    await Image.update({ containerImage: 'nats:bad' }, { where: { archId: 2 } })

    await check(running)
    await check(running)

    expect(await catalogImages()).to.eql(['nats:good', 'nats:good'])
    expect(CatalogItemImageManager.update).to.have.callCount(1)
    expect(ReconcileOutboxManager.enqueueAgentPropagation).to.have.callCount(1)
  })
})
