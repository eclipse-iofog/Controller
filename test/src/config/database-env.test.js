'use strict'

const { expect } = require('chai')
const fs = require('fs')
const os = require('os')
const path = require('path')

const CONFIG_PATH = require.resolve('../../../src/config')
const ENV_KEYS = ['DB_PROVIDER', 'CONFIG_PATH', 'DB_USE_SSL', 'DB_SSL_CA']

// A second load of the shared config would keep values of the first one, so load a separate copy
function loadConfig () {
  const saved = Object.keys(require.cache)
    .filter((key) => key === CONFIG_PATH || key.includes('/node_modules/nconf/'))
    .map((key) => [key, require.cache[key]])
  saved.forEach(([key]) => { delete require.cache[key] })
  try {
    return require(CONFIG_PATH)
  } finally {
    saved.forEach(([key, value]) => { require.cache[key] = value })
  }
}

describe('database environment variables', () => {
  let savedEnv

  beforeEach(() => {
    savedEnv = ENV_KEYS.map((key) => [key, process.env[key]])
  })

  afterEach(() => {
    for (const [key, value] of savedEnv) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })

  for (const provider of ['mysql', 'postgres']) {
    it(`DB_PROVIDER=${provider} puts the TLS settings on ${provider}`, () => {
      Object.assign(process.env, { DB_PROVIDER: provider, DB_USE_SSL: 'true', DB_SSL_CA: 'dGVzdA==' })

      const config = loadConfig()

      expect(config.getBoolean(`database.${provider}.useSSL`)).to.equal(true)
      expect(config.get(`database.${provider}.sslCA`)).to.equal('dGVzdA==')
      expect(config.get('database.sqlite.useSSL')).to.equal(undefined)
    })
  }

  it('uses the provider of the config file without DB_PROVIDER, and ignores an empty variable', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'controller-config-'))
    try {
      process.env.CONFIG_PATH = path.join(dir, 'config.yaml')
      fs.writeFileSync(process.env.CONFIG_PATH, 'database:\n  provider: mysql\n  mysql:\n    sslCA: ZmlsZQ==\n')
      delete process.env.DB_PROVIDER
      Object.assign(process.env, { DB_USE_SSL: 'true', DB_SSL_CA: '' })

      const config = loadConfig()

      expect(config.getBoolean('database.mysql.useSSL')).to.equal(true)
      expect(config.get('database.mysql.sslCA')).to.equal('ZmlsZQ==')
    } finally {
      fs.rmSync(dir, { recursive: true })
    }
  })
})
