'use strict'

const { expect } = require('chai')
const Sequelize = require('sequelize')

const DatabaseProvider = require('../../../src/data/providers/database-provider')

const GPS_DEVICE = '/dev/serial/by-id/usb-u-blox_AG_-_www.u-blox.com_u-blox_7_-_GPS_GNSS_Receiver-if00'
const ENGINES = { mysql: 'runVersionChainMySQL', postgres: 'runVersionChainPostgres' }

/**
 * Runs only when a server is given:
 *
 *   RECONCILE_CLAIM_HA_URL=mysql://user:password@host:3306/any RECONCILE_CLAIM_HA_DIALECT=mysql \
 *     node_modules/.bin/mocha test/src/data/fog-gps-columns-migration.test.js
 */
for (const [dialect, runChain] of Object.entries(ENGINES)) {
  const run = process.env.RECONCILE_CLAIM_HA_DIALECT === dialect ? describe : describe.skip
  run(`GPS columns of an agent (${dialect})`, function () {
    this.timeout(120000)

    const table = dialect === 'postgres' ? '"Fogs"' : 'Fogs'
    const name = `fog_gps_${process.pid}`
    let admin
    let db

    before(async () => {
      const url = new URL(process.env.RECONCILE_CLAIM_HA_URL)
      admin = new Sequelize(url.toString(), { dialect, logging: false })
      await admin.query(`CREATE DATABASE ${name}`)
      url.pathname = `/${name}`
      db = new Sequelize(url.toString(), { dialect, logging: false })
    })

    after(async () => {
      await db.close()
      await admin.query(`DROP DATABASE ${name}`)
      await admin.close()
    })

    async function readPosition (uuid) {
      const [rows] = await db.query(`SELECT latitude, longitude FROM ${table} WHERE uuid = '${uuid}'`)
      return [rows[0].latitude, rows[0].longitude]
    }

    it('keeps five decimals and a long device path after the upgrade', async () => {
      const provider = new DatabaseProvider()
      await provider[runChain](db, { untilVersion: '3.8.0' })
      await db.query(`INSERT INTO ${table} (uuid, name, latitude, longitude) VALUES ('a', 'a', 35.68123, 139.76712)`)
      await db.query(`INSERT INTO ${table} (uuid, name) VALUES ('b', 'b')`)
      await provider[runChain](db)

      expect(await readPosition('a')).to.deep.equal([35.68123, 139.76712])
      expect(await readPosition('b')).to.deep.equal([null, null])

      await db.query(`UPDATE ${table} SET latitude = -33.86882, longitude = 151.20929, gps_device = '${GPS_DEVICE}' WHERE uuid = 'b'`)
      expect(await readPosition('b')).to.deep.equal([-33.86882, 151.20929])
      const [rows] = await db.query(`SELECT gps_device FROM ${table} WHERE uuid = 'b'`)
      expect(rows[0].gps_device).to.equal(GPS_DEVICE)
    })
  })
}
