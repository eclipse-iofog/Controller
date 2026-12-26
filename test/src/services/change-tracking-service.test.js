const { expect } = require('chai')
const sinon = require('sinon')

const ChangeTrackingManager = require('../../../src/data/managers/change-tracking-manager')
const ChangeTrackingService = require('../../../src/services/change-tracking-service')

describe('ChangeTracking Service', () => {
  def('subject', () => ChangeTrackingService)
  def('sandbox', () => sinon.createSandbox())

  afterEach(() => $sandbox.restore())

  describe('.create()', () => {
    const transaction = {}
    const error = 'Error!'

    const ioFogUuid = 'testUuid'

    def('subject', () => $subject.create(ioFogUuid, transaction))
    def('createResponse', () => Promise.resolve())

    beforeEach(() => {
      $sandbox.stub(ChangeTrackingManager, 'create').returns($createResponse)
    })

    it('calls ChangeTrackingManager#create() with correct args', async () => {
      await $subject
      expect(ChangeTrackingManager.create).to.have.been.calledWith({
        iofogUuid: ioFogUuid,
        lastUpdated: sinon.match.string,
      }, transaction)
    })

    context('when ChangeTrackingManager#create() fails', () => {
      def('createResponse', () => Promise.reject(error))

      it(`fails with ${error}`, () => {
        return expect($subject).to.be.rejectedWith(error)
      })
    })

    context('when ChangeTrackingManager#create() succeeds', () => {
      it('fulfills the promise', () => {
        return expect($subject).to.eventually.equal(undefined)
      })
    })
  })

  describe('.update()', () => {
    const transaction = {}
    const error = 'Error!'

    const ioFogUuid = 'testUuid'
    const data = ChangeTrackingService.events.clean

    def('subject', () => $subject.update(ioFogUuid, data, transaction))
    def('updateResponse', () => Promise.resolve())



    beforeEach(() => {
      $sandbox.stub(ChangeTrackingManager, 'create').returns($updateResponse)
    })

    it('calls ChangeTrackingManager#create() with correct args', async () => {
      await $subject
      expect(ChangeTrackingManager.create).to.have.been.calledWith({
        ...data,
        iofogUuid: ioFogUuid,
        lastUpdated: sinon.match.string,
      }, transaction)
    })

    context('when ChangeTrackingManager#create() fails', () => {
      def('updateResponse', () => Promise.reject(error))

      it(`fails with ${error}`, () => {
        return expect($subject).to.be.rejectedWith(error)
      })
    })

    context('when ChangeTrackingManager#create() succeeds', () => {
      it('fulfills the promise', () => {
        return expect($subject).to.eventually.equal(undefined)
      })
    })
  })

  describe('.updateIfChanged()', () => {
    const transaction = {}
    const error = 'Error!'

    const ioFogUuid = 'testUuid'

    const data = ChangeTrackingService.events.clean

    def('subject', () => $subject.updateIfChanged(ioFogUuid, data, transaction))
    def('updateResponse', () => Promise.resolve())


    beforeEach(() => {
      $sandbox.stub(ChangeTrackingManager, 'create').returns($updateResponse)
    })

    it('calls ChangeTrackingManager#create() with correct args', async () => {
      await $subject
      expect(ChangeTrackingManager.create).to.have.been.calledWith({
        ...data,
        iofogUuid: ioFogUuid,
        lastUpdated: sinon.match.string,
      }, transaction)
    })

    context('when ChangeTrackingManager#create() fails', () => {
      def('updateResponse', () => Promise.reject(error))

      it(`fails with ${error}`, () => {
        return expect($subject).to.be.rejectedWith(error)
      })
    })

    context('when ChangeTrackingManager#create() succeeds', () => {
      it('fulfills the promise', () => {
        return expect($subject).to.eventually.equal(undefined)
      })
    })
  })

  describe('.getByIoFogUuid()', () => {
    const transaction = {}
    const error = 'Error!'

    const ioFogUuid = 'testUuid'

    def('subject', () => $subject.getByIoFogUuid(ioFogUuid, transaction))
    def('updateResponse', () => Promise.resolve([]))

    beforeEach(() => {
      $sandbox.stub(ChangeTrackingManager, 'findAll').returns($updateResponse)
    })

    it('calls ChangeTrackingManager#findOne() with correct args', async () => {
      await $subject
      expect(ChangeTrackingManager.findAll).to.have.been.calledWith({
        iofogUuid: ioFogUuid,
      }, transaction)
    })

    context('when ChangeTrackingManager#findOne() fails', () => {
      def('updateResponse', () => Promise.reject(error))

      it(`fails with ${error}`, () => {
        return expect($subject).to.be.rejectedWith(error)
      })
    })

    context('when ChangeTrackingManager#findOne() succeeds', () => {
      it('fulfills the promise', () => {
        return expect($subject).to.eventually.eql([])
      })
    })
  })

  describe('.readForAgent() and .resetIfNotUpdated()', () => {
    const transaction = {}
    const error = 'Error!'
    const ioFogUuid = 'testUuid'
    const time = (offset) => new Date(Date.now() + offset).toISOString()

    let rows

    // a table in memory
    beforeEach(() => {
      rows = [{ id: 3, config: true, lastUpdated: time(-60) }, { id: 7, volumeMounts: true, lastUpdated: time(-50) }]
      $sandbox.stub(ChangeTrackingManager, 'findAll').callsFake(async () => rows.map((row) => ({ ...row })))
      $sandbox.stub(ChangeTrackingManager, 'update').callsFake(async ({ id }, values) => {
        rows.filter((row) => id.includes(row.id)).forEach((row) => Object.assign(row, values))
      })
      $sandbox.stub(ChangeTrackingManager, 'delete').callsFake(async ({ id }) => {
        rows = rows.filter((row) => !id.includes(row.id))
      })
    })

    const read = () => $subject.readForAgent(ioFogUuid, transaction)
    const reset = (lastUpdated) => $subject.resetIfNotUpdated(ioFogUuid, lastUpdated, transaction)
    const ids = () => rows.map(({ id }) => id)

    def('subject', () => ChangeTrackingService)

    it('clears the changes that the agent has read', async () => {
      const { changes, lastUpdated } = await read()
      expect(changes.map(({ id }) => id)).to.eql([3, 7])
      expect(Date.parse(lastUpdated)).to.be.closeTo(Date.now(), 5000)
      expect(ChangeTrackingManager.findAll).to.have.been.calledWith({ iofogUuid: ioFogUuid }, transaction)
      await reset(lastUpdated)
      expect(ids()).to.eql([])
    })

    it('keeps a change that was saved after the read, with an older or the same time', async () => {
      const { lastUpdated } = await read()
      rows.push({ id: 5, lastUpdated: time(-1000) }, { id: 8, lastUpdated: lastUpdated.replace(/\d{6}Z$/, 'Z') })
      await reset(lastUpdated)
      expect(ids()).to.eql([5, 8])
    })

    it('clears what the agent has applied when a second read came in between', async () => {
      const first = await read()
      rows.push({ id: 9, lastUpdated: time(-1000) })
      const second = await read()
      expect(second.lastUpdated > first.lastUpdated).to.equal(true)
      await reset(first.lastUpdated)
      expect(ids()).to.eql([9])
      await reset(second.lastUpdated)
      expect(ids()).to.eql([])
    })

    it('returns the same value and writes nothing when there is nothing new', async () => {
      const first = await read()
      ChangeTrackingManager.update.resetHistory()
      expect((await read()).lastUpdated).to.equal(first.lastUpdated)
      expect(ChangeTrackingManager.update).to.not.have.been.called
    })

    it('accepts the time of a read from an earlier version', async () => {
      await reset(rows[0].lastUpdated)
      expect(ids()).to.eql([7])
    })

    it('handles many changes in parts, and the last ones one by one', async () => {
      rows = Array.from({ length: 1005 }, (_, id) => ({ id, lastUpdated: time(-60) }))
      const { lastUpdated } = await read()
      await reset(lastUpdated)
      expect(ids()).to.eql([])
      for (const stub of [ChangeTrackingManager.update, ChangeTrackingManager.delete]) {
        expect(stub.callCount).to.be.below(300)
        expect(stub.firstCall.args[0].id).to.have.length(51)
        expect(stub.lastCall.args[0].id).to.have.length(1)
      }
    })

    it('clears nothing without changes or without a value', async () => {
      await reset(undefined)
      expect(ids()).to.eql([3, 7])
      rows = []
      const { changes, lastUpdated } = await read()
      expect(changes).to.eql([])
      rows = [{ id: 1, lastUpdated: time(-1000) }]
      await reset(lastUpdated)
      expect(ids()).to.eql([1])
    })

    it(`fails with ${error}`, async () => {
      ChangeTrackingManager.findAll.rejects(new Error(error))
      await expect(read()).to.be.rejectedWith(error)
      await expect(reset(time(0))).to.be.rejectedWith(error)
    })
  })

  describe('events', () => {
    it('includes additive model and runtime class flags', () => {
      expect(ChangeTrackingService.events.clean.models).to.equal(false)
      expect(ChangeTrackingService.events.clean.runtimeClasses).to.equal(false)
      expect(ChangeTrackingService.events.clean.microserviceModels).to.equal(false)
      expect(ChangeTrackingService.events.clean.knowledge).to.equal(false)
      expect(ChangeTrackingService.events.clean.microserviceKnowledge).to.equal(false)
      expect(ChangeTrackingService.events.models).to.eql({ models: true })
      expect(ChangeTrackingService.events.runtimeClasses).to.eql({ runtimeClasses: true })
      expect(ChangeTrackingService.events.microserviceModels).to.eql({ microserviceModels: true })
      expect(ChangeTrackingService.events.knowledge).to.eql({ knowledge: true })
      expect(ChangeTrackingService.events.microserviceKnowledge).to.eql({ microserviceKnowledge: true })
      expect(ChangeTrackingService.events.prune).to.eql({ prune: true })
    })
  })
})
