const { expect } = require('chai')
const sinon = require('sinon')
const { X509Certificate } = require('crypto')

const CertificateService = require('../../../src/services/certificate-service')
const ChangeTrackingService = require('../../../src/services/change-tracking-service')
const CertificateManager = require('../../../src/data/managers/certificate-manager')
const MicroserviceEnvManager = require('../../../src/data/managers/microservice-env-manager')
const SecretManager = require('../../../src/data/managers/secret-manager')
const VolumeMountingManager = require('../../../src/data/managers/volume-mounting-manager')
const Errors = require('../../../src/helpers/errors')
const { generateSelfSignedCA } = require('../../../src/utils/cert')

const encode = (pem) => Buffer.from(pem).toString('base64')

describe('certificate renewal', () => {
  const transaction = {}
  const sandbox = sinon.createSandbox()
  let ca
  let secrets
  let certificates
  let mounts

  before(async () => {
    ca = await generateSelfSignedCA('test-ca')
  })

  beforeEach(() => {
    const never = () => false
    secrets = new Map([
      ['test-ca', { id: 1, name: 'test-ca', type: 'tls', data: { 'tls.crt': encode(ca.cert), 'tls.key': encode(ca.key), 'ca.crt': encode(ca.cert) } }]
    ])
    certificates = new Map([
      ['test-ca', { id: 1, name: 'test-ca', subject: 'test-ca', isCA: true, isExpired: never }]
    ])
    mounts = new Map()

    const find = (rows, where) => [...rows.values()].find((row) => Object.entries(where).every(([key, value]) => row[key] === value)) || null
    let nextId = 100

    sandbox.stub(SecretManager, 'findOne').callsFake(async (where) => find(secrets, where))
    sandbox.stub(SecretManager, 'getSecret').callsFake(async (name) => secrets.get(name) || null)
    sandbox.stub(SecretManager, 'createSecret').callsFake(async (name, type, data) => {
      secrets.set(name, { id: nextId++, name, type, data })
      return secrets.get(name)
    })
    sandbox.stub(SecretManager, 'updateSecret').callsFake(async (name, type, data) => Object.assign(secrets.get(name), { type, data }))
    sandbox.stub(SecretManager, 'deleteSecret').callsFake(async (name) => secrets.delete(name))

    sandbox.stub(CertificateManager, 'findOne').callsFake(async (where) => find(certificates, where))
    sandbox.stub(CertificateManager, 'findCertificateByName').callsFake(async (name) => certificates.get(name) || null)
    sandbox.stub(CertificateManager, 'findCertificatesByCA').callsFake(async (id) => [...certificates.values()].filter((row) => row.signedById === id))
    sandbox.stub(CertificateManager, 'findAllCAs').callsFake(async () => [...certificates.values()].filter((row) => row.isCA))
    sandbox.stub(CertificateManager, 'create').callsFake(async (row) => {
      certificates.set(row.name, { id: nextId++, isExpired: never, ...row })
    })
    sandbox.stub(CertificateManager, 'update').callsFake(async (where, values) => Object.assign(find(certificates, where) || {}, values))
    sandbox.stub(CertificateManager, 'updateCertificate').callsFake(async (id, values) => Object.assign(find(certificates, { id }), values))
    sandbox.stub(CertificateManager, 'deleteCertificate').callsFake(async (name) => certificates.delete(name))

    sandbox.stub(VolumeMountingManager, 'findAll').callsFake(async ({ secretName }) => [...mounts.values()].filter((row) => row.secretName === secretName))
    sandbox.stub(VolumeMountingManager, 'findOne').callsFake(async (where) => find(mounts, where))
    sandbox.stub(VolumeMountingManager, 'update').callsFake(async ({ name }, values) => Object.assign(mounts.get(name), values))
    sandbox.stub(VolumeMountingManager, 'delete').callsFake(async ({ name }) => mounts.delete(name))
    sandbox.stub(MicroserviceEnvManager, 'findAll').resolves([])
    sandbox.stub(ChangeTrackingService, 'update').resolves()
  })

  afterEach(() => sandbox.restore())

  async function issue (name, signedBy = 'test-ca') {
    await CertificateService.createCertificateEndpoint({
      name,
      subject: name,
      hosts: 'edge.example.com,10.0.0.5',
      ca: signedBy ? { type: 'direct', secretName: signedBy } : { type: 'self-signed' }
    }, transaction)
    mounts.set(name, {
      uuid: `uuid-${name}`,
      name,
      secretName: name,
      version: 1,
      getFogs: async () => [{ uuid: 'agent-1' }]
    })
    return { ...secrets.get(name).data }
  }

  const x509 = (data) => new X509Certificate(Buffer.from(data['tls.crt'], 'base64'))

  for (const name of ['nats-server-edge-1', 'nats-mqtt-server-edge-1', 'router-site-server-edge-1', 'router-local-server-edge-1']) {
    it(`keeps the volume mount of ${name}, replaces its content and tells the agent`, async () => {
      const before = await issue(name)

      const result = await CertificateService.renewCertificateEndpoint(name, transaction)

      expect(mounts.get(name)).to.include({ uuid: `uuid-${name}`, secretName: name, version: 2 })
      expect(ChangeTrackingService.update).to.have.been.calledOnceWith('agent-1', ChangeTrackingService.events.volumeMounts, transaction)
      const after = secrets.get(name).data
      expect(after['tls.crt']).to.not.equal(before['tls.crt'])
      expect(after['tls.key']).to.not.equal(before['tls.key'])
      expect(after['ca.crt']).to.equal(before['ca.crt'])
      expect(x509(after).verify(new X509Certificate(ca.cert).publicKey)).to.equal(true)
      expect(x509(after).checkHost('edge.example.com')).to.equal('edge.example.com')
      expect(result).to.include({ name, renewed: true, hosts: 'edge.example.com,10.0.0.5' })
    })
  }

  it('keeps the CA link and records what the new certificate says', async () => {
    await issue('nats-server-edge-1')
    const { id } = certificates.get('nats-server-edge-1')

    await CertificateService.renewCertificateEndpoint('nats-server-edge-1', transaction)

    const record = certificates.get('nats-server-edge-1')
    const issued = x509(secrets.get('nats-server-edge-1').data)
    expect(record).to.include({ id, signedById: 1, isCA: false })
    expect(record.validTo.getTime()).to.equal(new Date(issued.validTo).getTime())
    expect(BigInt(`0x${record.serialNumber}`)).to.equal(BigInt(`0x${issued.serialNumber}`))
  })

  it('finds the CA of a certificate whose link is lost and restores the link', async () => {
    await issue('nats-server-edge-1')
    certificates.get('nats-server-edge-1').signedById = null

    await CertificateService.renewCertificateEndpoint('nats-server-edge-1', transaction)

    expect(certificates.get('nats-server-edge-1').signedById).to.equal(1)
    expect(x509(secrets.get('nats-server-edge-1').data).verify(new X509Certificate(ca.cert).publicKey)).to.equal(true)
  })

  it('changes nothing when the CA of the certificate is not registered', async () => {
    const before = await issue('nats-server-edge-1')
    certificates.get('nats-server-edge-1').signedById = null
    certificates.delete('test-ca')

    await expect(CertificateService.renewCertificateEndpoint('nats-server-edge-1', transaction)).to.be.rejectedWith(Errors.ValidationError)

    expect(secrets.get('nats-server-edge-1').data).to.eql(before)
  })

  it('renews a self-signed certificate as self-signed', async () => {
    await issue('web', null)

    await CertificateService.renewCertificateEndpoint('web', transaction)

    const { data } = secrets.get('web')
    expect(data['ca.crt']).to.equal(data['tls.crt'])
    expect(certificates.get('web')).to.include({ signedById: null, isCA: false })
    expect(mounts.has('web')).to.equal(true)
  })

  it('marks a certificate that an earlier release recorded as a CA as a certificate', async () => {
    await issue('web', null)
    certificates.get('web').isCA = true

    await CertificateService.renewCertificateEndpoint('web', transaction)

    expect(certificates.get('web').isCA).to.equal(false)
  })

  it('finds the CA and the hosts of an uploaded certificate that has no record and no ca.crt', async () => {
    await issue('uploaded')
    certificates.delete('uploaded')
    delete secrets.get('uploaded').data['ca.crt']

    const result = await CertificateService.renewCertificateEndpoint('uploaded', transaction)

    expect(result.hosts).to.equal('edge.example.com,10.0.0.5')
    expect(certificates.get('uploaded').signedById).to.equal(1)
  })

  it('changes nothing when the stored certificate cannot be read', async () => {
    await issue('web', null)
    secrets.get('web').data = {}

    await expect(CertificateService.renewCertificateEndpoint('web', transaction)).to.be.rejectedWith(Errors.ValidationError)

    expect(secrets.get('web').data).to.eql({})
  })

  it('refuses to renew a CA', async () => {
    await expect(CertificateService.renewCertificateEndpoint('test-ca', transaction)).to.be.rejectedWith(Errors.ValidationError, /is a CA/)

    expect(secrets.get('test-ca').data['tls.crt']).to.equal(encode(ca.cert))
  })

  it('answers not found for an unknown name', () => {
    return expect(CertificateService.renewCertificateEndpoint('nothing', transaction)).to.be.rejectedWith(Errors.NotFoundError)
  })
})
