'use strict'

const { expect } = require('chai')
const fs = require('fs')
const os = require('os')
const path = require('path')
const Sequelize = require('sequelize')
const sinon = require('sinon')

const databaseProvider = require('../../../src/data/providers/database-factory')
const defineFogPlatformReconcileTask = require('../../../src/data/models/fogPlatformReconcileTask')
const FogPlatformReconcileTaskManager = require('../../../src/data/managers/fog-platform-reconcile-task-manager')
const defineFogPlatformStatus = require('../../../src/data/models/fogPlatformStatus')
const FogPlatformStatusManager = require('../../../src/data/managers/fog-platform-status-manager')
const defineServicePlatformReconcileTask = require('../../../src/data/models/servicePlatformReconcileTask')
const ServicePlatformReconcileTaskManager = require('../../../src/data/managers/service-platform-reconcile-task-manager')
const dbDialect = require('../../../src/helpers/db-dialect')

describe('reconcile-task-claim-ha', () => {
  const sandbox = sinon.createSandbox()

  describe('SKIP LOCKED claim path (mysql/postgres dialect)', () => {
    let queryStub
    let originalDbProvider

    beforeEach(() => {
      originalDbProvider = process.env.DB_PROVIDER
      process.env.DB_PROVIDER = 'postgres'

      queryStub = sandbox.stub(databaseProvider.sequelize, 'query').resolves([])
      sandbox.stub(databaseProvider.sequelize, 'getDialect').returns('postgres')
      sandbox.stub(databaseProvider.sequelize, 'transaction').callsFake(async (fn) => fn({}))
      sandbox.stub(FogPlatformReconcileTaskManager, 'getEntity').returns({
        getTableName: () => 'FogPlatformReconcileTasks',
        build: (row) => row,
        update: sandbox.stub().resolves([0]),
        findOne: sandbox.stub().resolves(null)
      })
    })

    afterEach(() => {
      if (originalDbProvider === undefined) {
        delete process.env.DB_PROVIDER
      } else {
        process.env.DB_PROVIDER = originalDbProvider
      }
      sandbox.restore()
    })

    it('uses FOR UPDATE SKIP LOCKED when dialect supports it', async () => {
      await FogPlatformReconcileTaskManager.claimNextFogTask('controller-a', 300)

      expect(queryStub).to.have.been.calledOnce
      const sql = queryStub.firstCall.args[0]
      expect(sql).to.include('FOR UPDATE SKIP LOCKED')
      expect(sql).to.include('"FogPlatformReconcileTasks"')
    })
  })

  describe('sqlite claim path', () => {
    let sequelize
    let dbPath
    let FogPlatformReconcileTask

    beforeEach(async () => {
      dbPath = path.join(os.tmpdir(), `controller-claim-${Date.now()}-${Math.random()}.sqlite`)
      sequelize = new Sequelize({
        dialect: 'sqlite',
        storage: dbPath,
        logging: false,
        pool: { max: 1, min: 0, idle: 10000 }
      })
      await sequelize.authenticate()

      FogPlatformReconcileTask = defineFogPlatformReconcileTask(sequelize, Sequelize.DataTypes)
      await FogPlatformReconcileTask.sync()

      const models = require('../../../src/data/models')
      models.FogPlatformReconcileTask = FogPlatformReconcileTask
      models.sequelize = sequelize
      sandbox.stub(databaseProvider, 'sequelize').value(sequelize)
    })

    afterEach(async () => {
      sandbox.restore()
      if (sequelize) {
        await sequelize.close()
      }
      for (const suffix of ['', '-wal', '-shm']) {
        try {
          fs.unlinkSync(dbPath + suffix)
        } catch (_) { /* ignore */ }
      }
    })

    it('claims each pending task at most once under concurrent claimers', async () => {
      await FogPlatformReconcileTask.bulkCreate([
        { fogUuid: 'fog-1', reason: 'spec-changed', status: 'pending' },
        { fogUuid: 'fog-2', reason: 'spec-changed', status: 'pending' },
        { fogUuid: 'fog-3', reason: 'spec-changed', status: 'pending' }
      ])

      const claims = await Promise.all([
        FogPlatformReconcileTaskManager.claimNextFogTask('controller-a', 300),
        FogPlatformReconcileTaskManager.claimNextFogTask('controller-b', 300),
        FogPlatformReconcileTaskManager.claimNextFogTask('controller-c', 300)
      ])

      const claimedIds = claims.filter(Boolean).map((task) => task.id)
      expect(claimedIds).to.have.length(3)
      expect(new Set(claimedIds).size).to.equal(3)

      const leaders = await FogPlatformReconcileTask.findAll({
        where: { status: 'in_progress' },
        order: [['id', 'ASC']]
      })
      expect(leaders).to.have.length(3)
      expect(new Set(leaders.map((row) => row.leaderUuid)).size).to.equal(3)
    })
  })

  describe('delete request during a running task', () => {
    let sequelize
    let FogTask

    beforeEach(async () => {
      sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false, pool: { max: 1, min: 1, idle: 10000 } })
      FogTask = defineFogPlatformReconcileTask(sequelize, Sequelize.DataTypes)
      await FogTask.sync()
      sandbox.stub(FogPlatformReconcileTaskManager, 'getEntity').returns(FogTask)
    })

    afterEach(async () => {
      sandbox.restore()
      await sequelize.close()
    })

    const start = (values) => FogTask.create({ fogUuid: 'fog-1', status: 'in_progress', leaderUuid: 'controller-a', ...values })
    const inTransaction = (fn) => sequelize.transaction(fn)

    it('keeps the delete task when the earlier run completes', async () => {
      const task = await start({ reason: 'spec-changed' })
      await inTransaction((t) => FogPlatformReconcileTaskManager.enqueueFogPlatformReconcileTask({ fogUuid: 'fog-1', reason: 'delete' }, t))
      await inTransaction((t) => FogPlatformReconcileTaskManager.completeFogTask(task, t))

      const left = await FogTask.findAll()
      expect(left.map((row) => `${row.reason} ${row.status}`)).to.eql(['delete pending'])
    })

    it('keeps the delete task when the earlier run fails for the last time', async () => {
      const task = await start({ reason: 'spec-changed', attempts: 9 })
      await inTransaction((t) => FogPlatformReconcileTaskManager.enqueueFogPlatformReconcileTask({ fogUuid: 'fog-1', reason: 'delete' }, t))
      await inTransaction((t) => FogPlatformReconcileTaskManager.recordFogTaskFailure(task, 'router failed', t))

      const left = await FogTask.findAll()
      expect(left.map((row) => `${row.reason} ${row.status} ${row.attempts}`)).to.eql(['delete pending 0'])
    })

    it('locks the running task before it takes it over', async () => {
      await start({ reason: 'spec-changed' })
      const findOne = sandbox.spy(FogTask, 'findOne')
      await inTransaction((t) => FogPlatformReconcileTaskManager.enqueueFogPlatformReconcileTask({ fogUuid: 'fog-1', reason: 'delete' }, t))
      expect(findOne.firstCall.args[0].lock).to.equal(true)
    })

    it('keeps the Deleting phase when the earlier run ends', async () => {
      const FogStatus = defineFogPlatformStatus(sequelize, Sequelize.DataTypes)
      await FogStatus.sync()
      sandbox.stub(FogPlatformStatusManager, 'getEntity').returns(FogStatus)
      const setPhase = (...args) => inTransaction((t) => FogPlatformStatusManager.setPhase('fog-1', ...args, t))
      const isDeleting = () => inTransaction((t) => FogPlatformStatusManager.lockAndCheckDeleting('fog-1', t))

      expect(await isDeleting()).to.equal(false)
      await setPhase('Progressing', { keepDeleting: true })
      await setPhase('Ready', { keepDeleting: true })
      expect((await FogStatus.findOne()).phase).to.equal('Ready')
      expect(await isDeleting()).to.equal(false)
      await setPhase('Deleting', {})
      await setPhase('Ready', { keepDeleting: true })
      expect((await FogStatus.findOne()).phase).to.equal('Deleting')
      expect(await isDeleting()).to.equal(true)
    })

    it('removes a task that no delete took over', async () => {
      const changed = await start({ reason: 'spec-changed' })
      const deleted = await start({ reason: 'delete' })
      await inTransaction((t) => FogPlatformReconcileTaskManager.completeFogTask(changed, t))
      await inTransaction((t) => FogPlatformReconcileTaskManager.completeFogTask(deleted, t))
      expect(await FogTask.count()).to.equal(0)
    })
  })

  describe('new service request during a running task', () => {
    let sequelize
    let ServiceTask

    beforeEach(async () => {
      sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false, pool: { max: 1, min: 1, idle: 10000 } })
      ServiceTask = defineServicePlatformReconcileTask(sequelize, Sequelize.DataTypes)
      await ServiceTask.sync()
      sandbox.stub(ServicePlatformReconcileTaskManager, 'getEntity').returns(ServiceTask)
    })

    afterEach(async () => {
      sandbox.restore()
      await sequelize.close()
    })

    const inTransaction = (fn) => sequelize.transaction(fn)
    const start = (reason, attempts = 0) => ServiceTask.create({ serviceName: 'api', reason, attempts, status: 'in_progress', leaderUuid: 'controller-a' })
    const request = (reason) => inTransaction((t) => ServicePlatformReconcileTaskManager.enqueueServicePlatformReconcileTask({
      serviceName: 'api', reason, specSnapshot: { name: 'api' }
    }, t))
    const left = async () => (await ServiceTask.findAll()).map((row) => `${row.reason} ${row.status} ${row.leaderUuid}`)

    for (const [running, requested] of [['spec-changed', 'delete'], ['delete', 'spec-changed']]) {
      it(`keeps a ${requested} request when the ${running} run completes`, async () => {
        const task = await start(running)
        await request(requested)
        await inTransaction((t) => ServicePlatformReconcileTaskManager.completeServiceTask(task, t))
        expect(await left()).to.eql([`${requested} pending null`])
      })
    }

    it('keeps the delete request when the earlier run fails for the last time', async () => {
      const task = await start('spec-changed', 9)
      await request('delete')
      await inTransaction((t) => ServicePlatformReconcileTaskManager.recordServiceTaskFailure(task, 'no address', t))
      expect(await left()).to.eql(['delete pending null'])
    })

    it('keeps the task with the running Controller until the run ends', async () => {
      await start('spec-changed')
      await request('delete')
      expect(await left()).to.eql(['delete in_progress controller-a'])
    })

    it('leaves a task alone that another Controller has taken over', async () => {
      const task = await start('spec-changed')
      await ServiceTask.update({ leaderUuid: 'controller-b' }, { where: {} })
      await inTransaction((t) => ServicePlatformReconcileTaskManager.completeServiceTask(task, t))
      expect(await left()).to.eql(['spec-changed in_progress controller-b'])
    })

    it('starts a delete at once when the task waits after failures', async () => {
      await ServiceTask.create({ serviceName: 'api', reason: 'spec-changed', status: 'pending', attempts: 9, nextAttemptAt: new Date(Date.now() + 600000) })
      await request('delete')
      const row = await ServiceTask.findOne()
      expect([row.reason, row.attempts, row.nextAttemptAt]).to.eql(['delete', 0, null])
    })

    it('removes the task when nothing new was requested', async () => {
      const task = await start('spec-changed')
      await inTransaction((t) => ServicePlatformReconcileTaskManager.completeServiceTask(task, t))
      expect(await left()).to.eql([])
    })
  })

  describe('concurrent claims on mysql/postgres (integration)', function () {
    const haUrl = process.env.RECONCILE_CLAIM_HA_URL

    before(function () {
      if (!haUrl) {
        this.skip()
      }
    })

    it('claims each task at most once with two parallel connections', async function () {
      this.timeout(30000)

      const dialect = process.env.RECONCILE_CLAIM_HA_DIALECT || 'postgres'
      const sequelizeA = new Sequelize(haUrl, { dialect, logging: false })
      const sequelizeB = new Sequelize(haUrl, { dialect, logging: false })

      const FogTaskA = defineFogPlatformReconcileTask(sequelizeA, Sequelize.DataTypes)
      const FogTaskB = defineFogPlatformReconcileTask(sequelizeB, Sequelize.DataTypes)
      await FogTaskA.sync({ force: true })

      await FogTaskA.bulkCreate([
        { fogUuid: 'fog-ha-1', reason: 'spec-changed', status: 'pending' },
        { fogUuid: 'fog-ha-2', reason: 'spec-changed', status: 'pending' }
      ])

      const claimWithConnection = async (sequelize, controllerUuid) => {
        return sequelize.transaction(async (transaction) => {
          const rows = await sequelize.query(
            `SELECT id FROM "FogPlatformReconcileTasks"
             WHERE status IN ('pending', 'in_progress')
               AND (leader_uuid IS NULL)
             ORDER BY id ASC
             LIMIT 1
             FOR UPDATE SKIP LOCKED`,
            { type: sequelize.QueryTypes.SELECT, transaction }
          )
          if (!rows.length) {
            return null
          }
          await sequelize.query(
            `UPDATE "FogPlatformReconcileTasks"
             SET leader_uuid = :leader, claimed_at = NOW(), status = 'in_progress'
             WHERE id = :id AND leader_uuid IS NULL`,
            {
              replacements: { leader: controllerUuid, id: rows[0].id },
              transaction
            }
          )
          return rows[0].id
        })
      }

      const [idA, idB] = await Promise.all([
        claimWithConnection(sequelizeA, 'replica-a'),
        claimWithConnection(sequelizeB, 'replica-b')
      ])

      expect(idA).to.be.a('number')
      expect(idB).to.be.a('number')
      expect(idA).to.not.equal(idB)

      await sequelizeA.close()
      await sequelizeB.close()
    })
  })
})
