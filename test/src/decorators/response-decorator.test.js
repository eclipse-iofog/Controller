const { expect } = require('chai')
const sinon = require('sinon')

const logger = require('../../../src/logger')
const { handleErrors } = require('../../../src/decorators/response-decorator')
const { NotFoundError } = require('../../../src/helpers/errors')

describe('Response Decorator', () => {
  const nodeEnv = process.env.NODE_ENV
  const errorCodes = [{ code: 404, errors: [NotFoundError] }]

  def('sandbox', () => sinon.createSandbox())

  beforeEach(() => {
    // handleErrors passes errors through when NODE_ENV is test
    process.env.NODE_ENV = 'production'
    $sandbox.stub(logger, 'error')
  })

  afterEach(() => {
    process.env.NODE_ENV = nodeEnv
    $sandbox.restore()
  })

  it('answers an unexpected error with 500 and logs its stack trace', async () => {
    const error = new TypeError('boom')
    const response = await handleErrors(async () => { throw error }, 200, errorCodes)()

    expect(response).to.eql({ code: 500, body: { name: 'TypeError', message: 'boom' } })
    expect(logger.error).to.have.been.calledWith(sinon.match({ stack: error.stack }))
  })

  it('answers a known error with its code and logs no stack trace', async () => {
    const response = await handleErrors(async () => { throw new NotFoundError('gone') }, 200, errorCodes)()

    expect(response).to.eql({ code: 404, body: { name: 'NotFoundError', message: 'gone' } })
    expect(logger.error).to.not.have.been.calledWith(sinon.match.has('stack'))
  })

  it('answers a thrown string with 500', async () => {
    const response = await handleErrors(async () => { throw 'plain text' }, 200, errorCodes)() // eslint-disable-line no-throw-literal

    expect(response.code).to.equal(500)
    expect(response.body.message).to.equal('plain text')
    expect(response.body).to.not.have.property('stack')
  })
})
