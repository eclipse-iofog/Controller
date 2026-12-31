'use strict'

const { expect } = require('chai')
const crypto = require('crypto')
const forge = require('node-forge')
const net = require('net')
const sinon = require('sinon')
const tls = require('tls')

const config = require('../../../src/config')
const PostgresDatabaseProvider = require('../../../src/data/providers/postgres')

const ENV_KEYS = ['DB_HOST', 'DB_PORT', 'DB_USERNAME', 'DB_PASSWORD', 'DB_NAME']
const DNS = 2
const IP = 7

/** A self-signed certificate, which is also its own CA. */
function createCertificate (altNames) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' }
  })
  const cert = forge.pki.createCertificate()
  cert.publicKey = forge.pki.publicKeyFromPem(publicKey)
  cert.serialNumber = '01'
  cert.validity.notBefore = new Date(Date.now() - 60 * 60 * 1000)
  cert.validity.notAfter = new Date(Date.now() + 60 * 60 * 1000)
  const name = [{ name: 'commonName', value: 'test-postgres' }]
  cert.setSubject(name)
  cert.setIssuer(name)
  cert.setExtensions([{ name: 'basicConstraints', cA: true }, { name: 'subjectAltName', altNames }])
  cert.sign(forge.pki.privateKeyFromPem(privateKey), forge.md.sha256.create())
  return { cert: forge.pki.certificateToPem(cert), key: privateKey }
}

function message (type, body) {
  const length = Buffer.alloc(4)
  length.writeInt32BE(body.length + 4)
  return Buffer.concat([Buffer.from(type), length, body])
}

/** A PostgreSQL server with TLS that accepts every login and answers every query with no rows. */
function startServer (certificate, received) {
  const ready = message('Z', Buffer.from('I'))
  const server = net.createServer((socket) => {
    socket.on('error', () => {})
    socket.once('data', () => {
      socket.write('S')
      const secure = new tls.TLSSocket(socket, { isServer: true, ...certificate })
      secure.on('error', () => {})
      secure.once('data', () => {
        received.logins++
        secure.write(Buffer.concat([message('R', Buffer.alloc(4)), ready]))
        secure.on('data', (chunk) => {
          if (chunk[0] === 'Q'.charCodeAt(0)) {
            secure.write(Buffer.concat([message('C', Buffer.from('SELECT 0\0')), ready]))
          } else {
            secure.end()
          }
        })
      })
    })
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)))
}

describe('PostgreSQL provider TLS', () => {
  const sandbox = sinon.createSandbox()
  let server
  let received
  let savedEnv

  async function createProvider (host, altNames) {
    const certificate = createCertificate(altNames)
    server = await startServer(certificate, received)
    Object.assign(process.env, {
      DB_HOST: host,
      DB_PORT: String(server.address().port),
      DB_USERNAME: 'controller',
      DB_PASSWORD: 'test-password',
      DB_NAME: 'controller'
    })
    const settings = {
      'database.postgres.useSSL': true,
      'database.postgres.sslCA': Buffer.from(certificate.cert).toString('base64')
    }
    const get = config.get.bind(config)
    sandbox.stub(config, 'get').callsFake((key, defaultValue) =>
      key in settings ? settings[key] : get(key, defaultValue))
    return new PostgresDatabaseProvider()
  }

  async function connectWithPool (provider) {
    // The pool uses its own options
    const { connectionManager } = provider.sequelize.dialect
    const connection = await connectionManager.connect(provider.sequelize.config)
    await connectionManager.disconnect(connection)
  }

  beforeEach(() => {
    received = { logins: 0 }
    savedEnv = ENV_KEYS.map((key) => [key, process.env[key]])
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

  for (const [host, altName] of [
    ['127.0.0.1', { type: IP, ip: '127.0.0.1' }],
    ['localhost', { type: DNS, value: 'localhost' }]
  ]) {
    it(`connects to ${host} when the certificate contains it`, async () => {
      const provider = await createProvider(host, [altName])

      await provider.initDB()
      await connectWithPool(provider)

      expect(received.logins).to.equal(2)
    })
  }

  for (const [host, altName] of [
    ['127.0.0.1', { type: IP, ip: '192.0.2.1' }],
    ['127.0.0.1', { type: DNS, value: 'localhost' }],
    ['localhost', { type: IP, ip: '127.0.0.1' }]
  ]) {
    it(`does not connect to ${host} when the certificate contains only ${altName.ip || altName.value}`, async () => {
      const provider = await createProvider(host, [altName])

      const initError = await provider.initDB().then(() => null, (err) => err)
      const poolError = await connectWithPool(provider).then(() => null, (err) => err)

      expect(initError).to.have.property('code', 'ERR_TLS_CERT_ALTNAME_INVALID')
      expect(poolError.parent).to.have.property('code', 'ERR_TLS_CERT_ALTNAME_INVALID')
      expect(received.logins).to.equal(0)
    })
  }
})
