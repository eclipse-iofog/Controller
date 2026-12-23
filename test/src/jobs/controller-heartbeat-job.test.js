const { expect } = require('chai')
const sinon = require('sinon')

const databaseProvider = require('../../../src/data/providers/database-factory')
const ClusterControllerService = require('../../../src/services/cluster-controller-service')
const SystemImageService = require('../../../src/services/system-image-service')
const { run } = require('../../../src/jobs/controller-heartbeat-job')

describe('controller-heartbeat-job', () => {
  def('sandbox', () => sinon.createSandbox())

  beforeEach(() => {
    $sandbox.stub(databaseProvider, 'sequelize').value({
      transaction: (options, callback) => (callback || options)({}),
      getDialect: () => 'postgres'
    })
    $sandbox.stub(ClusterControllerService, 'getCurrentControllerUuid').returns('controller-1')
    $sandbox.stub(ClusterControllerService, 'updateHeartbeat').resolves()
    $sandbox.stub(SystemImageService, 'syncSystemImages').resolves()
    $sandbox.useFakeTimers({ toFake: ['setTimeout'] })
  })

  afterEach(() => $sandbox.restore())

  it('checks the system images after the heartbeat', async () => {
    await run()

    expect(SystemImageService.syncSystemImages).to.have.been.calledAfter(ClusterControllerService.updateHeartbeat)
  })

  it('checks the system images when the heartbeat fails', async () => {
    ClusterControllerService.updateHeartbeat.rejects(new Error('database is busy'))

    await run()

    expect(SystemImageService.syncSystemImages).to.have.callCount(1)
  })
})
