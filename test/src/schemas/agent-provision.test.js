'use strict'

const { expect } = require('chai')

const Validator = require('../../../src/schemas')
const Errors = require('../../../src/helpers/errors')

describe('Agent provision schema', () => {
  async function reject (body) {
    try {
      await Validator.validate(body, Validator.schemas.agentProvision)
    } catch (error) {
      expect(error).to.be.instanceOf(Errors.ValidationError)
      return
    }
    expect.fail(`expected validation to reject type ${JSON.stringify(body.type)}`)
  }

  it('accepts every architecture type an Edgelet node can send', async () => {
    // 0 auto, 1 amd64, 2 arm64, 3 riscv64, 4 arm
    for (const type of [0, 1, 2, 3, 4]) {
      const response = await Validator.validate({ type, key: 'provision-key' }, Validator.schemas.agentProvision)
      expect(response.valid).to.equal(true)
    }
  })

  it('rejects architecture types outside 0 to 4', async () => {
    for (const type of [-1, 5, 1.5, '3']) {
      await reject({ type, key: 'provision-key' })
    }
  })
})
