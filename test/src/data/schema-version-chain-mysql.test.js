'use strict'

const { expect } = require('chai')
const Sequelize = require('sequelize')

const DatabaseProvider = require('../../../src/data/providers/database-provider')

const LARGE_COLUMNS = [
  ['ConfigMaps', 'data', false],
  ['Secrets', 'data', false],
  ['NatsAccounts', 'jwt', false],
  ['Microservices', 'config', true]
]

describe('schema version chain (mysql)', function () {
  this.timeout(120000)

  const provider = new DatabaseProvider()

  it('a database at 3.9.7 gets columns without the 64 KB limit', async () => {
    let migrationVersion = '3.9.7'
    let seederVersion = '3.9.7'
    const statements = []
    const db = {
      async query (sql, options = {}) {
        if (sql.startsWith('SELECT migration_version')) {
          return [[{ migration_version: migrationVersion }]]
        }
        if (sql.startsWith('SELECT seeder_version')) {
          return [[{ seeder_version: seederVersion }]]
        }
        if (sql.startsWith('SELECT MAX(id)')) {
          return [[{ maxId: 1 }]]
        }
        if (sql.startsWith('INSERT INTO SchemaVersion')) {
          migrationVersion = options.replacements[0]
        } else if (sql.startsWith('UPDATE SchemaVersion')) {
          seederVersion = options.replacements[0]
        } else if (sql.startsWith('ALTER TABLE')) {
          statements.push(sql)
        }
        return [[]]
      }
    }

    await provider.runVersionChainMySQL(db)

    expect(statements).to.deep.equal(LARGE_COLUMNS.map(([table, column, nullable]) =>
      `ALTER TABLE ${table} MODIFY COLUMN ${column} LONGTEXT${nullable ? '' : ' NOT NULL'};`
    ))
    expect(migrationVersion).to.equal('3.9.7.1')
    expect(seederVersion).to.equal('3.9.7.1')
  })

  /**
   * Needs a server, on which it creates and drops its own database. `npm test` does not pass the
   * variables on, so run mocha directly:
   *   RECONCILE_CLAIM_HA_URL=mysql://user:password@host:3306/any RECONCILE_CLAIM_HA_DIALECT=mysql \
   *     NODE_ENV=test npx mocha test/src/data/schema-version-chain-mysql.test.js
   */
  describe('on a server (integration)', () => {
    const database = `schema_chain_${process.pid}_${Date.now()}`
    let admin
    let sequelize

    before(async function () {
      const url = process.env.RECONCILE_CLAIM_HA_URL
      if (!url || process.env.RECONCILE_CLAIM_HA_DIALECT !== 'mysql') {
        this.skip()
      }
      admin = new Sequelize(url, { dialect: 'mysql', logging: false })
      const databaseUrl = new URL(url)
      databaseUrl.pathname = `/${database}`
      sequelize = new Sequelize(databaseUrl.toString(), { dialect: 'mysql', logging: false })
    })

    beforeEach(async () => {
      await admin.query(`CREATE DATABASE ${database}`)
    })

    afterEach(async () => {
      await admin.query(`DROP DATABASE IF EXISTS ${database}`)
    })

    after(async () => {
      if (admin) {
        await sequelize.close()
        await admin.close()
      }
    })

    async function readColumns () {
      const rows = await sequelize.query(
        `SELECT table_name AS tableName, column_name AS columnName, data_type AS dataType, is_nullable AS isNullable
         FROM information_schema.columns WHERE table_schema = :database`,
        { replacements: { database }, type: Sequelize.QueryTypes.SELECT }
      )
      return LARGE_COLUMNS.map(([table, column]) => {
        const row = rows.find((it) => it.tableName.toLowerCase() === table.toLowerCase() && it.columnName === column)
        return [table, column, row.dataType, row.isNullable === 'YES']
      })
    }

    const expectedColumns = (type) => LARGE_COLUMNS.map(([table, column, nullable]) => [table, column, type, nullable])

    it('a config map that did not fit can be saved after the upgrade, and keeps its content', async () => {
      const ConfigMap = require('../../../src/data/models/configMap')(sequelize, Sequelize.DataTypes)
      await provider.runVersionChainMySQL(sequelize, { untilVersion: '3.9.7' })
      expect(await readColumns()).to.deep.equal(expectedColumns('text'))

      const data = { small: 'content' }
      const configMap = await ConfigMap.create({ name: 'bundle', useVault: false, data })
      const large = { claims: 'x'.repeat(200 * 1024) }
      configMap.data = large
      const error = await configMap.save().then(() => null, (err) => err)
      expect(error && error.message).to.include('Data too long')

      await provider.runVersionChainMySQL(sequelize)
      expect(await readColumns()).to.deep.equal(expectedColumns('longtext'))
      const kept = await ConfigMap.findOne({ where: { name: 'bundle' } })
      expect(kept.data).to.deep.equal(data)

      kept.data = large
      await kept.save()
      const saved = await ConfigMap.findOne({ where: { name: 'bundle' } })
      expect(saved.data).to.deep.equal(large)
    })

    it('a fresh install and an upgrade from 3.8.0 have the same columns', async () => {
      await provider.runVersionChainMySQL(sequelize)
      expect(await readColumns()).to.deep.equal(expectedColumns('longtext'))

      await admin.query(`DROP DATABASE ${database}`)
      await admin.query(`CREATE DATABASE ${database}`)
      await provider.runVersionChainMySQL(sequelize, { untilVersion: '3.8.0' })
      await provider.runVersionChainMySQL(sequelize)
      expect(await readColumns()).to.deep.equal(expectedColumns('longtext'))
    })
  })
})
