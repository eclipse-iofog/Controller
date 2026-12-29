'use strict'

const { expect } = require('chai')
const crypto = require('crypto')
const net = require('net')
const sinon = require('sinon')

const config = require('../../../src/config')
const logger = require('../../../src/logger')
const MySqlDatabaseProvider = require('../../../src/data/providers/mysql')

const PASSWORD = 'test-password'
const SCRAMBLE = Buffer.from('abcdefghijklmnopqrst')
const PLUGIN = 'caching_sha2_password'
const ENV_KEYS = ['DB_HOST', 'DB_PORT', 'DB_USERNAME', 'DB_PASSWORD', 'DB_NAME']

function packet (sequence, payload) {
  const header = Buffer.alloc(4)
  header.writeUIntLE(payload.length, 0, 3)
  header[3] = sequence
  return Buffer.concat([header, payload])
}

function handshake () {
  // PROTOCOL_41, SECURE_CONNECTION, PLUGIN_AUTH, CONNECT_WITH_DB, no SSL
  const flags = 0x00000200 | 0x00008000 | 0x00080000 | 0x00000008
  const low = Buffer.alloc(2)
  low.writeUInt16LE(flags & 0xffff)
  const high = Buffer.alloc(2)
  high.writeUInt16LE(flags >>> 16)
  return Buffer.concat([
    Buffer.from([10]), Buffer.from('8.4.0\0'), Buffer.from([1, 0, 0, 0]),
    SCRAMBLE.subarray(0, 8), Buffer.from([0]), low, Buffer.from([45, 2, 0]), high,
    Buffer.from([21]), Buffer.alloc(10), SCRAMBLE.subarray(8), Buffer.from([0]),
    Buffer.from(`${PLUGIN}\0`)
  ])
}

/**
 * A MySQL server without TLS that has not cached the user, as after a restart: it asks for the full
 * caching_sha2_password login. It answers every command with OK.
 */
function startServer (received) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
  const ok = Buffer.from([0, 0, 0, 2, 0, 0, 0])
  const server = net.createServer((socket) => {
    let state = 'login'
    let buffered = Buffer.alloc(0)
    socket.on('error', () => {})
    socket.on('data', (chunk) => {
      buffered = Buffer.concat([buffered, chunk])
      while (buffered.length >= 4 && buffered.length >= 4 + buffered.readUIntLE(0, 3)) {
        const length = buffered.readUIntLE(0, 3)
        const sequence = buffered[3] + 1
        const payload = buffered.subarray(4, 4 + length)
        buffered = buffered.subarray(4 + length)
        if (state === 'login') {
          state = 'key'
          socket.write(packet(sequence, Buffer.from([1, 4])))
        } else if (state === 'key') {
          state = 'password'
          received.keyRequests++
          const pem = publicKey.export({ type: 'spki', format: 'pem' })
          socket.write(packet(sequence, Buffer.concat([Buffer.from([1]), Buffer.from(pem)])))
        } else if (state === 'password') {
          state = 'ready'
          const masked = crypto.privateDecrypt({
            key: privateKey,
            oaepHash: 'sha1',
            padding: crypto.constants.RSA_PKCS1_OAEP_PADDING
          }, payload)
          received.passwords.push(
            Buffer.from(masked.map((byte, i) => byte ^ SCRAMBLE[i % SCRAMBLE.length])).toString()
          )
          socket.write(packet(sequence, ok))
        } else if (payload[0] === 1) {
          socket.end()
        } else {
          socket.write(packet(sequence, ok))
        }
      }
    })
    socket.write(packet(0, handshake()))
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)))
}

describe('MySQL provider login', () => {
  const sandbox = sinon.createSandbox()
  let server
  let received
  let savedEnv
  let settings

  beforeEach(async () => {
    received = { keyRequests: 0, passwords: [] }
    server = await startServer(received)
    savedEnv = ENV_KEYS.map((key) => [key, process.env[key]])
    Object.assign(process.env, {
      DB_HOST: '127.0.0.1',
      DB_PORT: String(server.address().port),
      DB_USERNAME: 'controller',
      DB_PASSWORD: PASSWORD,
      DB_NAME: 'controller'
    })
    settings = {}
    const get = config.get.bind(config)
    sandbox.stub(config, 'get').callsFake((key, defaultValue) =>
      key in settings ? settings[key] : get(key, defaultValue))
    sandbox.stub(logger, 'warn')
  })

  afterEach(async () => {
    sandbox.restore()
    for (const [key, value] of savedEnv) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
    await new Promise((resolve) => server.close(resolve))
  })

  it('logs in without TLS when the server has not cached the user', async () => {
    const provider = new MySqlDatabaseProvider()

    await provider.initDB(true)
    // The pool uses its own options
    const connection = await provider.sequelize.dialect.connectionManager.connect(provider.sequelize.config)
    await provider.sequelize.dialect.connectionManager.disconnect(connection)

    expect(received.keyRequests).to.equal(2)
    expect(received.passwords).to.deep.equal([`${PASSWORD}\0`, `${PASSWORD}\0`])
    expect(logger.warn).to.have.been.calledOnceWith(sinon.match('does not use TLS'))
  })

  for (const value of [false, 'no']) {
    it(`does not ask for the key when allowPublicKeyRetrieval is ${value}`, async () => {
      settings['database.mysql.allowPublicKeyRetrieval'] = value
      const provider = new MySqlDatabaseProvider()

      const error = await provider.initDB(true).then(() => null, (err) => err)

      expect(error).to.have.property('code', 'PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED')
      expect(received).to.deep.equal({ keyRequests: 0, passwords: [] })
    })
  }
})
