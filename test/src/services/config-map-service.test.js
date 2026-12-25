const { expect } = require('chai')
const Sequelize = require('sequelize')
const sinon = require('sinon')

const ConfigMapManager = require('../../../src/data/managers/config-map-manager')
const MicroserviceEnvManager = require('../../../src/data/managers/microservice-env-manager')
const VolumeMountingManager = require('../../../src/data/managers/volume-mounting-manager')
const defineConfigMap = require('../../../src/data/models/configMap')
const ConfigMapService = require('../../../src/services/config-map-service')
const YamlParserService = require('../../../src/services/yaml-parser-service')

describe('ConfigMap Service, on sqlite', () => {
  def('sandbox', () => sinon.createSandbox())
  const transaction = null
  const name = 'app-config'
  let sequelize

  beforeEach(async () => {
    sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    const ConfigMap = defineConfigMap(sequelize, Sequelize.DataTypes)
    await sequelize.sync()
    $sandbox.stub(ConfigMapManager, 'getEntity').returns(ConfigMap)
    $sandbox.stub(VolumeMountingManager, 'findAll').resolves([])
    $sandbox.stub(MicroserviceEnvManager, 'findAll').resolves([])
    await ConfigMapService.createConfigMapEndpoint({ name, useVault: false, data: { key: 'old' } }, transaction)
  })

  afterEach(async () => {
    $sandbox.restore()
    await sequelize.close()
  })

  const update = async (body) => {
    await ConfigMapService.updateConfigMapEndpoint(name, body, transaction)
    const { data, immutable, useVault } = await ConfigMapService.getConfigMapEndpoint(name, transaction)
    return { data, immutable, useVault }
  }

  it('updates the data and keeps the other fields when only data is sent', async () => {
    expect(await update({ data: { key: 'new' } })).to.eql({ data: { key: 'new' }, immutable: false, useVault: false })
  })

  it('makes the ConfigMap immutable when asked, and refuses later updates', async () => {
    expect(await update({ data: { key: 'new' }, immutable: true })).to.eql({ data: { key: 'new' }, immutable: true, useVault: false })
    await expect(update({ data: { key: 'newer' } })).to.be.rejectedWith('immutable')
  })

  it('updates from YAML without a spec', async () => {
    const yaml = `kind: ConfigMap\nmetadata:\n  name: ${name}\ndata:\n  key: new\n`
    const body = await YamlParserService.parseConfigMapFile(yaml, { isUpdate: true, configMapName: name })

    expect(await update(body)).to.eql({ data: { key: 'new' }, immutable: false, useVault: false })
  })

  it('creates from YAML without a spec', async () => {
    const body = await YamlParserService.parseConfigMapFile('kind: ConfigMap\nmetadata:\n  name: other\ndata:\n  key: value\n')

    const created = await ConfigMapService.createConfigMapEndpoint({ ...body, useVault: false }, transaction)

    expect(created).to.include({ name: 'other', immutable: false })
  })
})
