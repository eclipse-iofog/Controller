const { expect } = require('chai')
const sinon = require('sinon')
const { createOperator, createAccount, fromPublic } = require('@nats-io/nkeys')

const config = require('../../../src/config')
const NatsAccountManager = require('../../../src/data/managers/nats-account-manager')
const NatsAccountDeleteClaimManager = require('../../../src/data/managers/nats-account-delete-claim-manager')
const NatsOperatorManager = require('../../../src/data/managers/nats-operator-manager')
const NatsUserManager = require('../../../src/data/managers/nats-user-manager')
const NatsAccountRuleManager = require('../../../src/data/managers/nats-account-rule-manager')
const NatsUserRuleManager = require('../../../src/data/managers/nats-user-rule-manager')
const ApplicationManager = require('../../../src/data/managers/application-manager')
const ConfigMapManager = require('../../../src/data/managers/config-map-manager')
const ConfigMapService = require('../../../src/services/config-map-service')
const ReconcileOutboxManager = require('../../../src/data/managers/reconcile-outbox-manager')
const SecretService = require('../../../src/services/secret-service')
const NatsAuthService = require('../../../src/services/nats-auth-service')
const NatsService = require('../../../src/services/nats-service')

function decodePart (jwt, index) {
  return JSON.parse(Buffer.from(jwt.split('.')[index], 'base64url').toString('utf8'))
}

function verifySignature (jwt, publicKey) {
  const [header, body, sig] = jwt.split('.')
  return fromPublic(publicKey).verify(new TextEncoder().encode(`${header}.${body}`), Buffer.from(sig, 'base64url'))
}

describe('NATS account delete claims', () => {
  def('sandbox', () => sinon.createSandbox())
  const transaction = {}
  let operatorKp
  let claims

  beforeEach(() => {
    operatorKp = createOperator()
    claims = []
    const operator = { id: 1, name: 'op', publicKey: operatorKp.getPublicKey(), seedSecretName: 'nats-operator-seed' }
    $sandbox.stub(NatsOperatorManager, 'findOne').resolves(operator)
    $sandbox.stub(SecretService, 'getSecretEndpoint').callsFake(async (name) => {
      if (name === 'nats-operator-seed') {
        return { data: { seed: new TextDecoder().decode(operatorKp.getSeed()) } }
      }
      return null
    })
    $sandbox.stub(NatsAccountDeleteClaimManager, 'findAll').callsFake(async () => claims.slice())
    $sandbox.stub(NatsAccountDeleteClaimManager, 'findOne').callsFake(async ({ accountPublicKey }) => claims.find((c) => c.accountPublicKey === accountPublicKey) || null)
    $sandbox.stub(NatsAccountDeleteClaimManager, 'create').callsFake(async (row) => {
      const created = { id: claims.length + 1, createdAt: new Date(), ...row }
      claims.push(created)
      return created
    })
    $sandbox.stub(NatsAccountDeleteClaimManager, 'update').callsFake(async ({ id }, values) => {
      const row = claims.find((c) => c.id === id)
      Object.assign(row, values)
    })
    $sandbox.stub(NatsAccountDeleteClaimManager, 'delete').callsFake(async ({ id }) => {
      claims = claims.filter((c) => c.id !== id)
    })
    $sandbox.stub(ReconcileOutboxManager, 'enqueueNats').resolves()
  })

  afterEach(() => $sandbox.restore())

  describe('deleteAccountForApplication', () => {
    const accountKp = createAccount()
    const account = { id: 10, name: 'sensors', applicationId: 3, publicKey: accountKp.getPublicKey(), seedSecretName: 'acc-seed' }

    beforeEach(() => {
      $sandbox.stub(NatsAccountManager, 'findOne').resolves(account)
      $sandbox.stub(NatsAccountManager, 'delete').resolves()
      $sandbox.stub(NatsUserManager, 'findAll').resolves([])
      $sandbox.stub(SecretService, 'deleteSecretEndpoint').resolves()
    })

    it('signs an operator delete claim for the account before deleting the row', async () => {
      await NatsAuthService.deleteAccountForApplication(3, transaction)

      expect(claims).to.have.length(1)
      expect(NatsAccountDeleteClaimManager.create).to.have.been.calledBefore(NatsAccountManager.delete)
      const { accountPublicKey, accountName, claim } = claims[0]
      expect(accountPublicKey).to.equal(account.publicKey)
      expect(accountName).to.equal('sensors')

      const header = decodePart(claim, 0)
      const payload = decodePart(claim, 1)
      expect(header.alg).to.equal('ed25519-nkey')
      expect(payload.sub).to.equal(operatorKp.getPublicKey())
      expect(payload.iss).to.equal(operatorKp.getPublicKey())
      expect(payload.exp).to.equal(undefined)
      expect(payload.nats.type).to.equal('generic')
      expect(payload.nats.version).to.equal(2)
      expect(payload.nats.accounts).to.deep.equal([account.publicKey])
      expect(payload.nats.issuer_account).to.equal(undefined)
      expect(verifySignature(claim, operatorKp.getPublicKey())).to.equal(true)
    })

    it('keeps the first claim when the account is deleted again', async () => {
      await NatsAuthService.deleteAccountForApplication(3, transaction)
      const first = claims[0].claim
      await NatsAuthService.deleteAccountForApplication(3, transaction)

      expect(claims).to.have.length(1)
      expect(claims[0].claim).to.equal(first)
    })
  })

  describe('ensureDeleteClaimsForAccountKeys', () => {
    const liveKey = createAccount().getPublicKey()
    const goneKey = createAccount().getPublicKey()
    const claimedKey = createAccount().getPublicKey()

    beforeEach(() => {
      $sandbox.stub(NatsAccountManager, 'findAll').resolves([{ publicKey: liveKey }])
      claims.push({ id: 99, accountPublicKey: claimedKey, claim: 'existing', createdAt: new Date() })
    })

    it('signs claims only for keys no account holds and no claim covers', async () => {
      const created = await NatsAuthService.ensureDeleteClaimsForAccountKeys([liveKey, goneKey, claimedKey, goneKey, 'not-a-key'], transaction)

      expect(created.map((c) => c.accountPublicKey)).to.deep.equal([goneKey])
      expect(decodePart(created[0].claim, 1).nats.accounts).to.deep.equal([goneKey])
      expect(claims.map((c) => c.accountPublicKey).sort()).to.deep.equal([claimedKey, goneKey].sort())
    })

    it('returns nothing when every key is accounted for', async () => {
      const created = await NatsAuthService.ensureDeleteClaimsForAccountKeys([liveKey, claimedKey], transaction)
      expect(created).to.deep.equal([])
      expect(NatsAccountDeleteClaimManager.create).to.not.have.been.called
    })
  })

  describe('listActiveDeleteClaims', () => {
    it('drops claims older than the retention period', async () => {
      const day = 24 * 60 * 60 * 1000
      const retention = NatsAuthService.DELETE_CLAIM_RETENTION_DAYS
      claims.push({ id: 1, accountPublicKey: 'A1', claim: 'old', createdAt: new Date(Date.now() - (retention + 1) * day) })
      claims.push({ id: 2, accountPublicKey: 'A2', claim: 'recent', createdAt: new Date(Date.now() - (retention - 1) * day) })

      const active = await NatsAuthService.listActiveDeleteClaims(transaction)

      expect(retention).to.equal(30)
      expect(active.map((c) => c.claim)).to.deep.equal(['recent'])
      expect(claims.map((c) => c.id)).to.deep.equal([2])
    })
  })

  describe('rotateOperator', () => {
    it('re-signs stored delete claims with the new operator key', async () => {
      const deletedKey = createAccount().getPublicKey()
      claims.push({ id: 1, accountPublicKey: deletedKey, claim: 'signed-by-old-key', createdAt: new Date() })
      $sandbox.stub(SecretService, 'updateSecretEndpointIfChanged').resolves()
      let newOperatorKey
      $sandbox.stub(NatsOperatorManager, 'update').callsFake(async (where, values) => {
        newOperatorKey = values.publicKey
      })
      $sandbox.stub(NatsAccountManager, 'findAll').resolves([])

      await NatsAuthService.rotateOperator(transaction)

      const payload = decodePart(claims[0].claim, 1)
      expect(newOperatorKey).to.be.a('string')
      expect(newOperatorKey).to.not.equal(operatorKp.getPublicKey())
      expect(payload.iss).to.equal(newOperatorKey)
      expect(payload.sub).to.equal(newOperatorKey)
      expect(payload.nats.accounts).to.deep.equal([deletedKey])
      expect(verifySignature(claims[0].claim, newOperatorKey)).to.equal(true)
    })
  })

  describe('resolver bundles', () => {
    const sysKp = createAccount()

    beforeEach(() => {
      $sandbox.stub(NatsAccountRuleManager, 'createOrUpdateIfChanged').resolves()
      $sandbox.stub(NatsUserRuleManager, 'createOrUpdateIfChanged').resolves()
      $sandbox.stub(NatsAccountManager, 'findOne').callsFake(async (query) => {
        if (query.isSystem) {
          return { id: 1, isSystem: true, publicKey: sysKp.getPublicKey(), jwt: 'sys.jwt' }
        }
        return null
      })
      $sandbox.stub(ApplicationManager, 'findAll').resolves([])
    })

    it('adds every active delete claim to the hub bundle', async () => {
      claims.push({ id: 1, accountPublicKey: 'ADELETED', claim: 'delete-jwt', createdAt: new Date() })

      const bundle = await NatsService._buildHubJwtBundle(transaction)

      expect(bundle).to.deep.equal({
        [`${sysKp.getPublicKey()}.jwt`]: 'sys.jwt',
        'ADELETED.delete-claim': 'delete-jwt'
      })
    })

    it('signs a claim for an account key that leaves a bundle with no account row', async () => {
      const goneKey = createAccount().getPublicKey()
      const movedKey = createAccount().getPublicKey()
      $sandbox.stub(NatsAccountManager, 'findAll').resolves([{ publicKey: sysKp.getPublicKey() }, { publicKey: movedKey }])
      $sandbox.stub(ConfigMapManager, 'getConfigMap').resolves({
        name: 'nats-jwt-bundle-leaf-1',
        data: {
          [`${sysKp.getPublicKey()}.jwt`]: 'sys.jwt',
          [`${goneKey}.jwt`]: 'gone.jwt',
          [`${movedKey}.jwt`]: 'moved.jwt'
        }
      })
      let written
      $sandbox.stub(ConfigMapService, 'updateConfigMapEndpoint').callsFake(async (name, { data }) => {
        written = data
      })

      const changed = await NatsService._ensureJwtBundleConfigMap('nats-jwt-bundle-leaf-1', { [`${sysKp.getPublicKey()}.jwt`]: 'sys.jwt' }, transaction)

      expect(changed).to.equal(true)
      expect(Object.keys(written).sort()).to.deep.equal([`${goneKey}.delete-claim`, `${sysKp.getPublicKey()}.jwt`].sort())
      expect(decodePart(written[`${goneKey}.delete-claim`], 1).nats.accounts).to.deep.equal([goneKey])
      expect(ReconcileOutboxManager.enqueueNats).to.have.been.calledOnce
    })
  })

  describe('Kubernetes hub bundle ConfigMap', () => {
    const k8sClient = require('../../../src/utils/k8s-client')

    function loadNatsServiceWithTxStub () {
      const txRunnerPath = require.resolve('../../../src/helpers/transaction-runner')
      const natsPath = require.resolve('../../../src/services/nats-service')
      delete require.cache[natsPath]
      delete require.cache[txRunnerPath]
      const runner = require('../../../src/helpers/transaction-runner')
      $sandbox.stub(runner, 'runInTransaction').callsFake(async (fn) => fn({}))
      return require('../../../src/services/nats-service')
    }

    after(() => {
      delete require.cache[require.resolve('../../../src/services/nats-service')]
      delete require.cache[require.resolve('../../../src/helpers/transaction-runner')]
    })

    it('replaces the whole data map and adds claims for stale account keys', async () => {
      const NatsServiceFresh = loadNatsServiceWithTxStub()
      const staleKey = createAccount().getPublicKey()
      $sandbox.stub(NatsAccountManager, 'findAll').resolves([{ publicKey: 'ASYS' }])
      $sandbox.stub(k8sClient, 'getConfigMap').resolves({
        data: { 'ASYS.jwt': 'sys.jwt', [`${staleKey}.jwt`]: 'stale.jwt' }
      })
      const replace = $sandbox.stub(k8sClient, 'replaceConfigMapData').resolves({})
      const patch = $sandbox.stub(k8sClient, 'patchConfigMap').resolves({})

      await NatsServiceFresh._patchK8sJwtBundleExternal({ 'ASYS.jwt': 'sys.jwt', 'ANEW.jwt': 'new.jwt' })

      expect(patch).to.not.have.been.called
      expect(replace).to.have.been.calledOnce
      const [name, data] = replace.firstCall.args
      expect(name).to.equal('iofog-nats-jwt-bundle')
      expect(Object.keys(data).sort()).to.deep.equal(['ANEW.jwt', 'ASYS.jwt', `${staleKey}.delete-claim`].sort())
    })

    context('when Controller checks the ConfigMap', () => {
      let previousControlPlane

      beforeEach(() => {
        previousControlPlane = process.env.CONTROL_PLANE
        process.env.CONTROL_PLANE = 'kubernetes'
        $sandbox.stub(config, 'getBoolean').withArgs('nats.enabled').returns(true)
        $sandbox.stub(ApplicationManager, 'findAll').resolves([{ id: 7, natsAccess: true }])
        $sandbox.stub(NatsAccountManager, 'findAll').resolves([])
        $sandbox.stub(NatsAccountManager, 'findOne').callsFake(async (where) => {
          if (where.isSystem) return { publicKey: 'ASYS', jwt: 'sys.jwt' }
          return where.applicationId === 7 ? { publicKey: 'AAPP', jwt: 'app.jwt' } : null
        })
        $sandbox.stub(k8sClient, 'replaceConfigMapData').resolves({})
      })

      afterEach(() => {
        if (previousControlPlane === undefined) {
          delete process.env.CONTROL_PLANE
        } else {
          process.env.CONTROL_PLANE = previousControlPlane
        }
      })

      it('adds the application accounts to a bundle with only the system account', async () => {
        const NatsServiceFresh = loadNatsServiceWithTxStub()
        $sandbox.stub(k8sClient, 'getConfigMap').resolves({ data: { 'ASYS.jwt': 'sys.jwt' } })

        await NatsServiceFresh.repairK8sHubJwtBundle()

        expect(k8sClient.replaceConfigMapData).to.have.been.calledOnceWith('iofog-nats-jwt-bundle', {
          'ASYS.jwt': 'sys.jwt',
          'AAPP.jwt': 'app.jwt'
        })
      })

      it('leaves a complete bundle alone', async () => {
        const NatsServiceFresh = loadNatsServiceWithTxStub()
        $sandbox.stub(k8sClient, 'getConfigMap').resolves({ data: { 'AAPP.jwt': 'app.jwt', 'ASYS.jwt': 'sys.jwt' } })

        await NatsServiceFresh.repairK8sHubJwtBundle()

        expect(k8sClient.replaceConfigMapData).to.not.have.been.called
      })

      it('does nothing when the ConfigMap does not exist yet', async () => {
        const NatsServiceFresh = loadNatsServiceWithTxStub()
        $sandbox.stub(k8sClient, 'getConfigMap').resolves(null)

        await NatsServiceFresh.repairK8sHubJwtBundle()

        expect(k8sClient.replaceConfigMapData).to.not.have.been.called
      })

      it('does not read Kubernetes before the hub has a system account', async () => {
        const NatsServiceFresh = loadNatsServiceWithTxStub()
        NatsAccountManager.findOne.resolves(null)
        $sandbox.stub(k8sClient, 'getConfigMap').resolves(null)

        await NatsServiceFresh.repairK8sHubJwtBundle()

        expect(k8sClient.getConfigMap).to.not.have.been.called
      })

      it('does nothing when NATS is off', async () => {
        config.getBoolean.withArgs('nats.enabled').returns(false)
        const NatsServiceFresh = loadNatsServiceWithTxStub()
        $sandbox.stub(k8sClient, 'getConfigMap').resolves(null)

        await NatsServiceFresh.repairK8sHubJwtBundle()

        expect(k8sClient.getConfigMap).to.not.have.been.called
      })

      it('does nothing outside Kubernetes', async () => {
        process.env.CONTROL_PLANE = 'remote'
        const NatsServiceFresh = loadNatsServiceWithTxStub()
        $sandbox.stub(k8sClient, 'getConfigMap').resolves(null)

        await NatsServiceFresh.repairK8sHubJwtBundle()

        expect(k8sClient.getConfigMap).to.not.have.been.called
      })
    })

    it('does not patch an unchanged bundle', async () => {
      const NatsServiceFresh = loadNatsServiceWithTxStub()
      $sandbox.stub(k8sClient, 'getConfigMap').resolves({ data: { 'ASYS.jwt': 'sys.jwt' } })
      const replace = $sandbox.stub(k8sClient, 'replaceConfigMapData').resolves({})

      await NatsServiceFresh._patchK8sJwtBundleExternal({ 'ASYS.jwt': 'sys.jwt' })

      expect(replace).to.not.have.been.called
    })
  })
})
