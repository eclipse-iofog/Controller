'use strict'

const { expect } = require('chai')
const fs = require('fs')
const os = require('os')
const path = require('path')
const Sequelize = require('sequelize')
const sinon = require('sinon')

const DatabaseProvider = require('../../../src/data/providers/database-provider')
const RouterService = require('../../../src/services/router-service')
const CatalogService = require('../../../src/services/catalog-service')
const MicroservicesService = require('../../../src/services/microservices-service')
const FogManager = require('../../../src/data/managers/iofog-manager')
const RouterManager = require('../../../src/data/managers/router-manager')
const SecretManager = require('../../../src/data/managers/secret-manager')
const ApplicationManager = require('../../../src/data/managers/application-manager')
const MicroserviceManager = require('../../../src/data/managers/microservice-manager')
const MicroservicePortManager = require('../../../src/data/managers/microservice-port-manager')
const MicroserviceEnvManager = require('../../../src/data/managers/microservice-env-manager')
const MicroserviceStatusManager = require('../../../src/data/managers/microservice-status-manager')
const MicroserviceExecStatusManager = require('../../../src/data/managers/microservice-exec-status-manager')
const MicroserviceCapAddManager = require('../../../src/data/managers/microservice-cap-add-manager')

const PREVIOUS_VERSION = '3.9.7.2'
const MIGRATIONS = path.resolve(__dirname, '../../../src/data/migrations')

/**
 * Returns the Microservices row that Controller creates for the router of an agent. The service
 * generates the uuid and the listener names, so this test does not repeat an assumption about them.
 */
async function createRouterRow (fogUuid, routerMode, catalogItemId) {
  const sandbox = sinon.createSandbox()
  try {
    sandbox.stub(CatalogService, 'getRouterCatalogItem').resolves({ id: catalogItemId })
    sandbox.stub(FogManager, 'findOne').resolves({ uuid: fogUuid, name: fogUuid })
    sandbox.stub(SecretManager, 'getSecret').resolves(null)
    sandbox.stub(ApplicationManager, 'findOne').resolves({ id: 1, isSystem: true })
    sandbox.stub(RouterManager, 'findOne').resolves(null)
    sandbox.stub(RouterManager, 'create').callsFake(async (data) => ({ id: 1, ...data }))
    for (const manager of [
      MicroservicePortManager, MicroserviceEnvManager, MicroserviceStatusManager,
      MicroserviceExecStatusManager, MicroserviceCapAddManager
    ]) {
      sandbox.stub(manager, 'create').resolves()
    }
    sandbox.stub(MicroserviceManager, 'findOne').resolves(null)
    sandbox.stub(MicroservicesService, 'injectServiceAccountVolume').resolves({ created: false })
    const create = sandbox.stub(MicroserviceManager, 'create').callsFake(async (data) => data)

    await RouterService.createRouterForFog({ routerMode, host: '10.0.0.1', containerEngine: 'edgelet' }, fogUuid, [], {})
    const { uuid, iofogUuid, config } = create.firstCall.args[0]
    return { uuid, iofogUuid, catalogItemId, config: JSON.parse(config) }
  } finally {
    sandbox.restore()
  }
}

function localListener (config) {
  const listeners = Object.values(config.listeners).filter((listener) => listener.port === 5672)
  expect(listeners).to.have.length(1)
  return listeners[0]
}

const ENGINES = {
  sqlite: {
    file: 'sqlite/db_migration_sqlite_v3.9.7.3.sql',
    async open () {
      const storage = path.join(os.tmpdir(), `router-loopback-${process.pid}-${Date.now()}.sqlite`)
      const db = new Sequelize({ dialect: 'sqlite', storage, logging: false })
      return {
        db,
        migrate: (options) => new DatabaseProvider().runVersionChainSQLite(storage, options),
        async close () {
          await db.close()
          for (const suffix of ['', '-wal', '-shm']) { fs.rmSync(storage + suffix, { force: true }) }
        }
      }
    }
  },
  mysql: { file: 'mysql/db_migration_mysql_v3.9.7.3.sql', open: () => openOnServer('mysql', 'runVersionChainMySQL') },
  postgres: { file: 'postgres/db_migration_pg_v3.9.7.3.sql', open: () => openOnServer('postgres', 'runVersionChainPostgres') }
}

async function openOnServer (dialect, runChain) {
  const url = process.env.RECONCILE_CLAIM_HA_URL
  const name = `router_loopback_${process.pid}_${Date.now()}`
  const admin = new Sequelize(url, { dialect, logging: false })
  await admin.query(`CREATE DATABASE ${name}`)
  const databaseUrl = new URL(url)
  databaseUrl.pathname = `/${name}`
  const db = new Sequelize(databaseUrl.toString(), { dialect, logging: false })
  return {
    db,
    migrate: (options) => new DatabaseProvider()[runChain](db, options),
    async close () {
      await db.close()
      await admin.query(`DROP DATABASE ${name}`)
      await admin.close()
    }
  }
}

/**
 * SQLite always runs. A server runs only when one is given, as in schema-version-chain-mysql.test.js:
 *
 *   RECONCILE_CLAIM_HA_URL=postgres://user:password@host:5432/any RECONCILE_CLAIM_HA_DIALECT=postgres \
 *     npm test -- test/src/data/router-amqp-loopback-migration.test.js
 */
for (const [dialect, engine] of Object.entries(ENGINES)) {
  describe(`router local AMQP loopback migration (${dialect})`, () => {
    let connection
    let edge
    let interior
    let already
    let app

    const table = (name) => dialect === 'postgres' ? `"${name}"` : name

    const insert = (row) => connection.db.query(
      `INSERT INTO ${table('Microservices')} (uuid, iofog_uuid, catalog_item_id, config)
       VALUES (:uuid, :iofogUuid, :catalogItemId, :config)`,
      { replacements: { ...row, config: row.config && typeof row.config === 'object' ? JSON.stringify(row.config) : row.config } })

    async function readRaw (uuid) {
      const [row] = await connection.db.query(`SELECT config FROM ${table('Microservices')} WHERE uuid = :uuid`,
        { replacements: { uuid }, type: Sequelize.QueryTypes.SELECT })
      return row.config
    }

    const read = async (uuid) => JSON.parse(await readRaw(uuid))

    before(async function () {
      const onServer = dialect !== 'sqlite'
      if (onServer && (!process.env.RECONCILE_CLAIM_HA_URL || process.env.RECONCILE_CLAIM_HA_DIALECT !== dialect)) {
        this.skip()
      }
      this.timeout(60000)
      connection = await engine.open()
      await connection.migrate({ untilVersion: PREVIOUS_VERSION })

      const catalogItems = await connection.db.query(`SELECT id, name FROM ${table('CatalogItems')} ORDER BY id`,
        { type: Sequelize.QueryTypes.SELECT })
      const routerId = catalogItems.find((item) => item.name === 'Router').id
      const otherId = catalogItems.find((item) => item.name !== 'Router').id

      const fogs = ['fog-edge', 'fog-interior', 'fog-already', 'fog-app', 'fog-empty', 'fog-text', 'fog-null', 'fog-bare']
      for (const fog of fogs) {
        await connection.db.query(`INSERT INTO ${table('Fogs')} (uuid, name) VALUES (:fog, :fog)`, { replacements: { fog } })
      }

      // Routers as an earlier version stored them: every listener on all interfaces.
      edge = await createRouterRow('fog-edge', 'edge', routerId)
      interior = await createRouterRow('fog-interior', 'interior', routerId)
      for (const row of [edge, interior]) {
        localListener(row.config).host = '0.0.0.0'
        await insert(row)
      }
      // A router that has the loopback address already.
      already = await createRouterRow('fog-already', 'edge', routerId)
      await insert(already)
      // Not a router, but with the same listener.
      app = { ...await createRouterRow('fog-app', 'edge', routerId), catalogItemId: otherId }
      localListener(app.config).host = '0.0.0.0'
      await insert(app)
      // Configurations that are empty or not JSON, on routers and on other microservices.
      for (const [kind, catalogItemId] of [['router', routerId], ['app', otherId]]) {
        await insert({ uuid: `${kind}-null`, iofogUuid: 'fog-null', catalogItemId, config: null })
        await insert({ uuid: `${kind}-empty`, iofogUuid: 'fog-empty', catalogItemId, config: '' })
        await insert({ uuid: `${kind}-text`, iofogUuid: 'fog-text', catalogItemId, config: 'not json at all' })
        await insert({ uuid: `${kind}-bare`, iofogUuid: 'fog-bare', catalogItemId, config: '{}' })
      }
      await insert({ uuid: 'router-no-agent', iofogUuid: null, catalogItemId: routerId, config: '{"listeners":{}}' })

      await connection.migrate()
    })

    after(async () => {
      if (connection) { await connection.close() }
    })

    async function expectMigrated () {
      for (const row of [edge, interior]) {
        const expected = JSON.parse(JSON.stringify(row.config))
        localListener(expected).host = '127.0.0.1'
        expect(await read(row.uuid)).to.deep.equal(expected)
      }
    }

    it('the test rows have different ids for the router and its agent', () => {
      for (const row of [edge, interior, already]) {
        expect(row.uuid).to.not.equal(row.iofogUuid)
      }
    })

    it('binds the local AMQP listener of existing routers to loopback and changes nothing else', expectMigrated)

    it('leaves a router that has the loopback address already as it is', async () => {
      expect(await readRaw(already.uuid)).to.equal(JSON.stringify(already.config))
    })

    it('leaves other microservices as they are', async () => {
      expect(await readRaw(app.uuid)).to.equal(JSON.stringify(app.config))
    })

    it('leaves configurations that are empty or not JSON as they are', async () => {
      for (const kind of ['router', 'app']) {
        expect(await readRaw(`${kind}-null`)).to.equal(null)
        expect(await readRaw(`${kind}-empty`)).to.equal('')
        expect(await readRaw(`${kind}-text`)).to.equal('not json at all')
        expect(await readRaw(`${kind}-bare`)).to.equal('{}')
      }
      expect(await readRaw('router-no-agent')).to.equal('{"listeners":{}}')
    })

    it('changes nothing when it runs a second time', async () => {
      const all = () => connection.db.query(`SELECT uuid, config FROM ${table('Microservices')} ORDER BY uuid`,
        { type: Sequelize.QueryTypes.SELECT })
      const first = await all()
      // The version check would skip the file, so run its statement directly.
      await connection.db.query(fs.readFileSync(path.join(MIGRATIONS, engine.file), 'utf8'))
      expect(await all()).to.deep.equal(first)
      await expectMigrated()
    })
  })
}
