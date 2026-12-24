const { expect } = require('chai')
const sinon = require('sinon')

const NatsService = require('../../../src/services/nats-service')
const { run } = require('../../../src/jobs/nats-hub-bundle-job')

describe('nats-hub-bundle-job', () => {
  def('sandbox', () => sinon.createSandbox())

  afterEach(() => $sandbox.restore())

  it('checks the bundle again after a failed check', async () => {
    const clock = $sandbox.useFakeTimers({ toFake: ['setTimeout'] })
    $sandbox.stub(NatsService, 'repairK8sHubJwtBundle').rejects(new Error('Kubernetes does not answer'))

    await run()
    expect(NatsService.repairK8sHubJwtBundle).to.have.callCount(1)

    await clock.tickAsync(60 * 1000)
    expect(NatsService.repairK8sHubJwtBundle).to.have.callCount(2)
  })
})
