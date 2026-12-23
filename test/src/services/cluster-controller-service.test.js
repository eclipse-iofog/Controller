const { expect } = require('chai')
const sinon = require('sinon')

const ClusterControllerService = require('../../../src/services/cluster-controller-service')
const ClusterControllerManager = require('../../../src/data/managers/cluster-controller-manager')

describe('Cluster Controller Service', () => {
  def('sandbox', () => sinon.createSandbox())
  afterEach(() => $sandbox.restore())

  describe('.listClusterControllers()', () => {
    const transaction = {}
    const activeRow = {
      uuid: 'active-uuid',
      host: 'controller-pod-a',
      processId: 1,
      lastHeartbeat: new Date(),
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date()
    }
    const inactiveRow = {
      uuid: 'inactive-uuid',
      host: 'controller-pod-b',
      processId: 1,
      lastHeartbeat: new Date(),
      isActive: false,
      createdAt: new Date(),
      updatedAt: new Date()
    }

    beforeEach(() => {
      $sandbox.stub(ClusterControllerManager, 'findAll').callsFake((where) => {
        const rows = [activeRow, inactiveRow]
        if (where && where.isActive === true) {
          return Promise.resolve(rows.filter((row) => row.isActive))
        }
        return Promise.resolve(rows)
      })
    })

    it('returns only active controllers by default', async () => {
      const result = await ClusterControllerService.listClusterControllers(false, transaction)

      expect(ClusterControllerManager.findAll).to.have.been.calledWith({ isActive: true }, transaction)
      expect(result).to.have.length(1)
      expect(result[0].uuid).to.equal('active-uuid')
      expect(result[0].isActive).to.equal(true)
    })

    it('returns all controllers when includeInactive is true', async () => {
      const result = await ClusterControllerService.listClusterControllers(true, transaction)

      expect(ClusterControllerManager.findAll).to.have.been.calledWith({}, transaction)
      expect(result).to.have.length(2)
      expect(result.map((row) => row.uuid)).to.deep.equal(['active-uuid', 'inactive-uuid'])
    })
  })

  describe('longest-running controller', () => {
    const transaction = {}
    const secondsAgo = (seconds) => new Date(Date.now() - seconds * 1000)
    const controller = (uuid, startedAgo, heartbeatAgo) => ({
      uuid, createdAt: secondsAgo(startedAgo), lastHeartbeat: secondsAgo(heartbeatAgo), isActive: true
    })

    beforeEach(async () => {
      $sandbox.stub(ClusterControllerManager, 'findOne').resolves({ uuid: 'own' })
      $sandbox.stub(ClusterControllerManager, 'update').resolves()
      $sandbox.stub(ClusterControllerManager, 'findAll')
      await ClusterControllerService.initializeControllerUuid(transaction)
      ClusterControllerManager.update.resetHistory()
    })

    const isLongestRunning = (...controllers) => {
      ClusterControllerManager.findAll.resolves(controllers)
      return ClusterControllerService.isLongestRunningController(transaction)
    }

    it('is this controller when it runs alone', async () => {
      expect(await isLongestRunning(controller('own', 10, 0))).to.equal(true)
    })

    it('is this controller when the others started later', async () => {
      expect(await isLongestRunning(controller('new', 10, 0), controller('own', 600, 20))).to.equal(true)
    })

    it('is another controller that started earlier and missed fewer than three heartbeats', async () => {
      expect(await isLongestRunning(controller('own', 10, 0), controller('old', 600, 80))).to.equal(false)
    })

    it('is this controller when the earlier one missed three heartbeats', async () => {
      expect(await isLongestRunning(controller('own', 10, 0), controller('old', 600, 100))).to.equal(true)
    })

    it('is one controller only when two started at the same time', async () => {
      const createdAt = secondsAgo(10)
      const own = { ...controller('own', 10, 0), createdAt }

      expect(await isLongestRunning({ ...controller('a', 10, 0), createdAt }, own)).to.equal(false)
      expect(await isLongestRunning({ ...controller('z', 10, 0), createdAt }, own)).to.equal(true)
    })

    it('is not this controller once it shuts down, and a late heartbeat does not bring it back', async () => {
      await ClusterControllerService.deactivateCurrentController(transaction)
      await ClusterControllerService.updateHeartbeat('own', transaction)

      expect(ClusterControllerManager.update).to.have.been.calledOnceWith({ uuid: 'own' }, { isActive: false }, transaction)
      expect(await isLongestRunning(controller('own', 600, 0))).to.equal(false)
    })
  })
})
