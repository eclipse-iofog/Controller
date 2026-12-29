'use strict'

const { expect } = require('chai')
const fs = require('fs')
const os = require('os')
const path = require('path')
const sqlite3 = require('sqlite3').verbose()

const DatabaseProvider = require('../../../src/data/providers/database-provider')

function sqliteGet (db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row)))
  })
}

function sqliteRun (db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) { err ? reject(err) : resolve(this) })
  })
}

function sqliteClose (db) {
  return new Promise((resolve, reject) => {
    db.close((err) => (err ? reject(err) : resolve()))
  })
}

function openSqlite (dbPath) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(dbPath, (err) => (err ? reject(err) : resolve(db)))
  })
}

function cleanupSqlite (dbPath) {
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(dbPath + suffix) } catch (_) { /* ignore */ }
  }
}

// A representative router microservice config, as the Controller stores it: a listeners map
// keyed by <uuid>-<role>, every listener bound to all interfaces before this migration.
function routerConfig (uuid) {
  return {
    listeners: {
      [`${uuid}-amqp`]: { host: '0.0.0.0', name: `${uuid}-amqp`, port: 5672, role: 'normal' },
      [`${uuid}-amqps`]: { host: '0.0.0.0', name: `${uuid}-amqps`, port: 5671, role: 'normal' },
      [`${uuid}-inter-router`]: { host: '0.0.0.0', name: `${uuid}-inter-router`, port: 55671, role: 'inter-router' },
      [`${uuid}-edge`]: { host: '0.0.0.0', name: `${uuid}-edge`, port: 45671, role: 'edge' }
    },
    sslProfiles: {},
    connectors: {}
  }
}

async function configOf (db, uuid) {
  const row = await sqliteGet(db, 'SELECT config FROM Microservices WHERE uuid = ?', [uuid])
  return JSON.parse(row.config)
}

describe('router local AMQP loopback migration (v3.9.7.2, sqlite)', () => {
  let dbPath
  let db
  let routerCatalogId

  beforeEach(async () => {
    dbPath = path.join(os.tmpdir(), `router-loopback-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`)
    const provider = new DatabaseProvider()
    // Build the database up to the version before this migration, then seed as an existing install would be.
    await provider.runVersionChainSQLite(dbPath, { untilVersion: '3.9.7.1' })
    db = await openSqlite(dbPath)

    const routerCatalog = await sqliteGet(db,
      "SELECT id FROM CatalogItems WHERE name = 'Router' AND category = 'SYSTEM' AND publisher = 'Eclipse ioFog' AND registry_id = 1")
    routerCatalogId = routerCatalog.id

    // An existing router, still bound to all interfaces.
    await sqliteRun(db, 'INSERT INTO Microservices (uuid, config, catalog_item_id) VALUES (?, ?, ?)',
      ['router-existing', JSON.stringify(routerConfig('router-existing')), routerCatalogId])
    // A router already on loopback (e.g. built new after the source fix) — must be left alone.
    const already = routerConfig('router-already')
    already.listeners['router-already-amqp'].host = '127.0.0.1'
    await sqliteRun(db, 'INSERT INTO Microservices (uuid, config, catalog_item_id) VALUES (?, ?, ?)',
      ['router-already', JSON.stringify(already), routerCatalogId])
    // A non-router microservice that happens to carry a <uuid>-amqp listener — must be left alone.
    const appConfig = { listeners: { 'app-ms-amqp': { host: '0.0.0.0', name: 'app-ms-amqp', port: 5672, role: 'normal' } } }
    await sqliteRun(db, 'INSERT INTO Microservices (uuid, config, catalog_item_id) VALUES (?, ?, ?)',
      ['app-ms', JSON.stringify(appConfig), 999])
    // A router row with no amqp listener — must not error.
    await sqliteRun(db, 'INSERT INTO Microservices (uuid, config, catalog_item_id) VALUES (?, ?, ?)',
      ['router-noamqp', JSON.stringify({ listeners: {} }), routerCatalogId])
    // Non-router microservices whose config is not JSON. The migration must not read these as
    // JSON, or it would fail on the whole database and block the upgrade.
    await sqliteRun(db, 'INSERT INTO Microservices (uuid, config, catalog_item_id) VALUES (?, ?, ?)',
      ['app-null', null, 998])
    await sqliteRun(db, 'INSERT INTO Microservices (uuid, config, catalog_item_id) VALUES (?, ?, ?)',
      ['app-empty', '', 998])
    await sqliteRun(db, 'INSERT INTO Microservices (uuid, config, catalog_item_id) VALUES (?, ?, ?)',
      ['app-text', 'not json at all', 998])

    await sqliteClose(db)
    // Apply the remaining chain, which runs this migration.
    await provider.runVersionChainSQLite(dbPath)
    db = await openSqlite(dbPath)
  })

  afterEach(async () => {
    if (db) { await sqliteClose(db) }
    cleanupSqlite(dbPath)
  })

  it('binds the local AMQP listener of an existing router to loopback', async () => {
    const config = await configOf(db, 'router-existing')
    expect(config.listeners['router-existing-amqp'].host).to.equal('127.0.0.1')
  })

  it('leaves the TLS and router-to-router listeners on all interfaces', async () => {
    const config = await configOf(db, 'router-existing')
    expect(config.listeners['router-existing-amqps'].host).to.equal('0.0.0.0')
    expect(config.listeners['router-existing-inter-router'].host).to.equal('0.0.0.0')
    expect(config.listeners['router-existing-edge'].host).to.equal('0.0.0.0')
  })

  it('changes nothing else in the stored configuration', async () => {
    const before = routerConfig('router-existing')
    before.listeners['router-existing-amqp'].host = '127.0.0.1'
    const after = await configOf(db, 'router-existing')
    expect(after).to.deep.equal(before)
  })

  it('does not touch a non-router microservice', async () => {
    const config = await configOf(db, 'app-ms')
    expect(config.listeners['app-ms-amqp'].host).to.equal('0.0.0.0')
  })

  it('does not touch a router already bound to loopback', async () => {
    const config = await configOf(db, 'router-already')
    expect(config.listeners['router-already-amqp'].host).to.equal('127.0.0.1')
  })

  it('leaves a router with no local AMQP listener unchanged', async () => {
    const config = await configOf(db, 'router-noamqp')
    expect(config.listeners).to.deep.equal({})
  })

  it('completes without reading a non-router config that is not JSON', async () => {
    // The migration in beforeEach already ran over these rows; it must have left them as they were.
    const rows = {}
    for (const uuid of ['app-null', 'app-empty', 'app-text']) {
      rows[uuid] = (await sqliteGet(db, 'SELECT config FROM Microservices WHERE uuid = ?', [uuid])).config
    }
    expect(rows['app-null']).to.equal(null)
    expect(rows['app-empty']).to.equal('')
    expect(rows['app-text']).to.equal('not json at all')
  })

  it('is safe to apply a second time', async () => {
    // Re-run the migration statements directly (the version gate would otherwise skip them),
    // to prove the WHERE clause makes a repeat run a no-op.
    const migrationPath = path.resolve(
      __dirname, '../../../src/data/migrations/sqlite/db_migration_sqlite_v3.9.7.2.sql')
    const statements = fs.readFileSync(migrationPath, 'utf8').split(';').map((s) => s.trim()).filter(Boolean)
    for (const statement of statements) { await sqliteRun(db, statement) }

    const existing = await configOf(db, 'router-existing')
    const already = await configOf(db, 'router-already')
    expect(existing.listeners['router-existing-amqp'].host).to.equal('127.0.0.1')
    expect(already.listeners['router-already-amqp'].host).to.equal('127.0.0.1')
  })
})
