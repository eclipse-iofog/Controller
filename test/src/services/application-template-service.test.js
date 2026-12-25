const { expect } = require('chai')
const sinon = require('sinon')

const ApplicationTemplateManager = require('../../../src/data/managers/application-template-manager')
const ApplicationTemplateService = require('../../../src/services/application-template-service')
const Validator = require('../../../src/schemas')

describe('Application Template Service', () => {
  def('sandbox', () => sinon.createSandbox())
  const transaction = {}

  afterEach(() => $sandbox.restore())

  describe('.getApplicationDataFromTemplate()', () => {
    it('sets an empty service account on a microservice without one and keeps the others', async () => {
      const serviceAccount = { roleRef: { kind: 'Role', name: 'viewer' } }
      const application = { microservices: [{ name: 'without-role' }, { name: 'with-role', serviceAccount }] }
      $sandbox.stub(Validator, 'validate').resolves(true)
      $sandbox.stub(ApplicationTemplateManager, 'findOnePopulated').resolves({
        toJSON: () => ({ name: 'template', variables: [], applicationJSON: JSON.stringify(application) })
      })

      const result = await ApplicationTemplateService.getApplicationDataFromTemplate({ name: 'template' }, false, transaction)

      expect(result.microservices.map((microservice) => microservice.serviceAccount)).to.eql([{}, serviceAccount])
    })
  })
})
