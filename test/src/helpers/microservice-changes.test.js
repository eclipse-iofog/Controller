const { expect } = require('chai')

const Changes = require('../../../src/helpers/microservice-changes')

describe('Microservice Changes', () => {
  describe('.scalarChanged()', () => {
    it('ignores a field that is not in the update', () => {
      expect(Changes.scalarChanged(undefined, 'host')).to.equal(false)
    })

    it('treats null and an empty string as not set', () => {
      expect(Changes.scalarChanged('', null)).to.equal(false)
      expect(Changes.scalarChanged('', 'host')).to.equal(true)
    })

    it('tells zero and false from a value that is not set', () => {
      expect(Changes.scalarChanged(0, null)).to.equal(true)
      expect(Changes.scalarChanged(false, true)).to.equal(true)
    })
  })

  describe('.numberChanged()', () => {
    it('accepts a number that the database returns with six digits', () => {
      expect(Changes.numberChanged(1048576, 1048576)).to.equal(false)
      expect(Changes.numberChanged(1048576, 1048580)).to.equal(false)
      expect(Changes.numberChanged(1 / 3, 0.333333)).to.equal(false)
    })

    it('sees another number', () => {
      expect(Changes.numberChanged(1048576, 524288)).to.equal(true)
      expect(Changes.numberChanged(0.5, 0.75)).to.equal(true)
      expect(Changes.numberChanged(-1, null)).to.equal(true)
      expect(Changes.numberChanged(null, 512)).to.equal(true)
    })
  })

  describe('.annotationsChanged()', () => {
    it('compares the content, not the order of the keys', () => {
      expect(Changes.annotationsChanged('{"a":"1","b":"2"}', '{"b":"2","a":"1"}')).to.equal(false)
      expect(Changes.annotationsChanged('{"a":"1"}', '{"a":"2"}')).to.equal(true)
      expect(Changes.annotationsChanged('{}', null)).to.equal(false)
    })
  })

  describe('.envChanged()', () => {
    it('sees a new value behind the same secret reference', () => {
      const env = { key: 'A', value: 'old', valueFromSecret: 'secret/key' }
      expect(Changes.envChanged([env], [{ ...env, id: 1, valueFromConfigMap: null }])).to.equal(false)
      expect(Changes.envChanged([{ ...env, value: 'new' }], [env])).to.equal(true)
    })

    it('sees a removed variable', () => {
      expect(Changes.envChanged([], [{ key: 'A', value: '1' }])).to.equal(true)
      expect(Changes.envChanged([], [])).to.equal(false)
    })
  })

  describe('.volumeMappingsChanged()', () => {
    it('applies the default type and scope', () => {
      const mapping = { hostDestination: '/a', containerDestination: '/b', accessMode: 'rw' }
      expect(Changes.volumeMappingsChanged([mapping], [{ ...mapping, type: 'bind', scope: 'private' }])).to.equal(false)
      expect(Changes.volumeMappingsChanged([mapping], [{ ...mapping, type: 'bind', scope: 'shared' }])).to.equal(true)
    })
  })

  describe('.portsChanged()', () => {
    const stored = [{ portInternal: 80, portExternal: 8080, isUdp: false }]

    it('takes a port without a protocol as tcp', () => {
      expect(Changes.portsChanged([{ internal: 80, external: 8080 }], stored)).to.equal(false)
      expect(Changes.portsChanged([{ internal: 80, external: 8080, protocol: 'udp' }], stored)).to.equal(true)
    })
  })

  describe('.healthCheckChanged()', () => {
    it('takes a health check without a test as none', () => {
      expect(Changes.healthCheckChanged({ test: undefined }, undefined)).to.equal(false)
      expect(Changes.healthCheckChanged({ test: undefined }, { test: null })).to.equal(false)
      expect(Changes.healthCheckChanged({ test: undefined }, { test: '["CMD","true"]' })).to.equal(true)
    })

    it('compares the test and the timings', () => {
      const stored = { test: '["CMD","true"]', interval: 10, timeout: null }
      expect(Changes.healthCheckChanged({ test: '["CMD","true"]', interval: 10 }, stored)).to.equal(false)
      expect(Changes.healthCheckChanged({ test: '["CMD","true"]', interval: 20 }, stored)).to.equal(true)
    })
  })
})
