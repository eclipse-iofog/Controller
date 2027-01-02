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
    ).concat([
      'ALTER TABLE Fogs MODIFY COLUMN latitude DOUBLE;',
      'ALTER TABLE Fogs MODIFY COLUMN longitude DOUBLE;',
      'ALTER TABLE Fogs MODIFY COLUMN gps_device TEXT;'
    ]))
    expect(migrationVersion).to.equal('3.9.7.4')
    expect(seederVersion).to.equal('3.9.7.4')
  })

  function databaseThatRefusesDefault (statements, codeWithoutStrict) {
    let strict = true
    return {
      transaction: (work) => work('transaction'),
      async query (sql, options = {}) {
        statements.push([sql, options.transaction])
        if (sql.includes("REPLACE(@@SESSION.sql_mode")) {
          strict = false
        } else if (sql === 'SET SESSION sql_mode = @controller_sql_mode') {
          strict = true
        } else if (sql.includes("DEFAULT ''") && (strict || codeWithoutStrict)) {
          throw Object.assign(new Error('refused'), {
            parent: { code: strict ? 'ER_BLOB_CANT_HAVE_DEFAULT' : codeWithoutStrict, message: 'refused' }
          })
        }
        return [[]]
      }
    }
  }

  it('repeats only a statement with a TEXT default without strict mode, on one connection', async () => {
    const statements = []
    const db = databaseThatRefusesDefault(statements)

    await provider.applyMysqlStatements(db, "CREATE TABLE a (t TEXT DEFAULT ''); CREATE TABLE b (t TEXT);")

    expect(statements.map(([sql, transaction]) => [sql.split('(')[0].trim(), transaction])).to.deep.equal([
      ['CREATE TABLE a', undefined],
      ['SET @controller_sql_mode = @@SESSION.sql_mode', 'transaction'],
      ['SET SESSION sql_mode = REPLACE', 'transaction'],
      ['CREATE TABLE a', 'transaction'],
      ['SET SESSION sql_mode = @controller_sql_mode', 'transaction'],
      ['CREATE TABLE b', undefined]
    ])
  })

  it('sets the mode back and reports the error when the repeated statement fails', async () => {
    const statements = []
    const db = databaseThatRefusesDefault(statements, 'ER_OTHER')

    const error = await provider.applyMysqlStatements(db, "CREATE TABLE a (t TEXT DEFAULT '');").then(() => null, (err) => err)

    expect(error.parent.code).to.equal('ER_OTHER')
    expect(statements.at(-1)).to.deep.equal(['SET SESSION sql_mode = @controller_sql_mode', 'transaction'])
  })

  it('ignores a column that a stopped migration has already added', async () => {
    const statements = []
    const db = databaseThatRefusesDefault(statements, 'ER_DUP_FIELDNAME')

    await provider.applyMysqlStatements(db, "ALTER TABLE a ADD COLUMN t TEXT DEFAULT ''; CREATE TABLE b (t TEXT);")

    expect(statements.at(-1)[0]).to.equal('CREATE TABLE b (t TEXT);')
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

    async function readMode () {
      const [row] = await sequelize.query('SELECT @@SESSION.sql_mode AS mode', { type: Sequelize.QueryTypes.SELECT })
      return row.mode
    }

    it('a new installation and an upgrade from 3.8.0 have the same column in strict mode', async () => {
      const mode = await readMode()
      expect(mode).to.include('STRICT_TRANS_TABLES')
      const readColumn = async () => {
        const [row] = await sequelize.query('SHOW COLUMNS FROM MicroserviceStatuses LIKE \'image_pull_status\'',
          { type: Sequelize.QueryTypes.SELECT })
        return [row.Type, row.Null]
      }

      await provider.runVersionChainMySQL(sequelize)
      expect(await readColumn()).to.deep.equal(['text', 'YES'])
      expect(await readMode()).to.equal(mode)

      await admin.query(`DROP DATABASE ${database}`)
      await admin.query(`CREATE DATABASE ${database}`)
      await sequelize.query(`USE ${database}`)
      await provider.runVersionChainMySQL(sequelize, { untilVersion: '3.8.0' })
      await provider.runVersionChainMySQL(sequelize)
      // As if Controller had stopped right after the column was added
      await sequelize.query("DELETE FROM SchemaVersion WHERE migration_version LIKE '3.9.4%' OR migration_version LIKE '3.9.7%'")
      await provider.runVersionChainMySQL(sequelize)
      expect(await readColumn()).to.deep.equal(['text', 'YES'])
      expect(await readMode()).to.equal(mode)
    })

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
