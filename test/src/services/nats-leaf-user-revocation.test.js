const { expect } = require('chai')
const sinon = require('sinon')
const { createOperator, createAccount, createUser } = require('@nats-io/nkeys')

const NatsAccountManager = require('../../../src/data/managers/nats-account-manager')
const NatsOperatorManager = require('../../../src/data/managers/nats-operator-manager')
const NatsUserManager = require('../../../src/data/managers/nats-user-manager')
const NatsAccountRuleManager = require('../../../src/data/managers/nats-account-rule-manager')
const NatsUserRuleManager = require('../../../src/data/managers/nats-user-rule-manager')
const MicroserviceManager = require('../../../src/data/managers/microservice-manager')
const NatsConnectionManager = require('../../../src/data/managers/nats-connection-manager')
const ApplicationManager = require('../../../src/data/managers/application-manager')
const ReconcileOutboxManager = require('../../../src/data/managers/reconcile-outbox-manager')
const SecretService = require('../../../src/services/secret-service')
const NatsAuthService = require('../../../src/services/nats-auth-service')
const NatsService = require('../../../src/services/nats-service')

function revocationsOf (jwt) {
  const payload = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'))
  return (payload.nats && payload.nats.revocations) || {}
}

describe('NATS leaf user revocation', () => {
  def('sandbox', () => sinon.createSandbox())
  const transaction = {}
  const fog = { uuid: 'agent-1', name: 'Edge 1', natsMicroserviceUuid: 'nats-ms-1' }
  let accounts
  let users

  function makeAccount (id, applicationId, extra = {}) {
    const kp = createAccount()
    return {
      id,
      name: `app-${id}`,
      applicationId,
      publicKey: kp.getPublicKey(),
      seedSecretName: `acc-seed-${id}`,
      seed: new TextDecoder().decode(kp.getSeed()),
      jwt: null,
      ...extra
    }
  }

  const LEAF_RULE_ID = 7
  const USER_RULE_ID = 3

  function makeUser (id, accountId, name, microserviceUuid = 'nats-ms-1', extra = {}) {
    return {
      id,
      accountId,
      name,
      microserviceUuid,
      isBearer: false,
      natsUserRuleId: LEAF_RULE_ID,
      publicKey: createUser().getPublicKey(),
      credsSecretName: `creds-${id}`,
      ...extra
    }
  }

  beforeEach(() => {
    const operatorKp = createOperator()
    accounts = [makeAccount(10, 1), makeAccount(20, 2), makeAccount(30, null, { isLeafSystem: true })]
    users = []
    $sandbox.stub(NatsOperatorManager, 'findOne').resolves({ id: 1, seedSecretName: 'op-seed' })
    $sandbox.stub(SecretService, 'getSecretEndpoint').callsFake(async (name) => {
      if (name === 'op-seed') {
        return { data: { seed: new TextDecoder().decode(operatorKp.getSeed()) } }
      }
      const account = accounts.find((a) => a.seedSecretName === name)
      return account ? { data: { seed: account.seed } } : null
    })
    $sandbox.stub(SecretService, 'deleteSecretEndpoint').resolves()
    $sandbox.stub(ApplicationManager, 'findOne').resolves(null)
    $sandbox.stub(NatsAccountRuleManager, 'findOne').resolves(null)
    $sandbox.stub(NatsUserRuleManager, 'findOne').callsFake(async ({ name }) =>
      name === 'default-leaf-user' ? { id: LEAF_RULE_ID, name } : null
    )
    $sandbox.stub(MicroserviceManager, 'findOne').callsFake(async ({ iofogUuid, name }) =>
      iofogUuid === fog.uuid && name === 'nats' ? { uuid: 'nats-ms-1' } : null
    )
    $sandbox.stub(NatsAccountManager, 'findOne').callsFake(async ({ id }) => accounts.find((a) => a.id === id) || null)
    $sandbox.stub(NatsAccountManager, 'update').callsFake(async ({ id }, values) => {
      Object.assign(accounts.find((a) => a.id === id), values)
    })
    $sandbox.stub(NatsUserManager, 'findAll').callsFake(async (where) => users.filter((u) =>
      Object.entries(where).every(([key, value]) => u[key] === value)
    ))
    $sandbox.stub(NatsUserManager, 'delete').callsFake(async ({ id }) => {
      users = users.filter((u) => u.id !== id)
    })
    $sandbox.stub(ReconcileOutboxManager, 'enqueueNats').resolves()
  })

  afterEach(() => $sandbox.restore())

  describe('revokeStaleLeafUsersForFog', () => {
    it('revokes the leaf user of an account the agent no longer bridges', async () => {
      const kept = makeUser(1, 10, 'leaf-edge-1')
      const stale = makeUser(2, 20, 'leaf-edge-1')
      users.push(kept, stale)

      const count = await NatsAuthService.revokeStaleLeafUsersForFog(fog, [10], transaction)

      expect(count).to.equal(1)
      expect(users.map((u) => u.id)).to.eql([1])
      expect(revocationsOf(accounts[1].jwt)).to.have.property(stale.publicKey)
      expect(accounts[0].jwt).to.equal(null)
      expect(SecretService.deleteSecretEndpoint).to.have.been.calledOnceWith('creds-2', transaction)
      expect(ReconcileOutboxManager.enqueueNats).to.have.been.calledOnce
      const payload = ReconcileOutboxManager.enqueueNats.firstCall.args[0]
      expect(payload).to.include({ reason: 'account-created', applicationId: 2 })
    })

    it('revokes every leaf user of the agent when nothing is kept', async () => {
      users.push(makeUser(1, 10, 'leaf-edge-1'), makeUser(2, 20, 'leaf-edge-1'))

      const count = await NatsAuthService.revokeStaleLeafUsersForFog(fog, [], transaction)

      expect(count).to.equal(2)
      expect(users).to.have.length(0)
      expect(Object.keys(revocationsOf(accounts[0].jwt))).to.have.length(1)
      expect(Object.keys(revocationsOf(accounts[1].jwt))).to.have.length(1)
    })

    it('keeps revocations that the account already had', async () => {
      const first = makeUser(1, 20, 'leaf-edge-1')
      users.push(first)
      await NatsAuthService.revokeStaleLeafUsersForFog(fog, [], transaction)
      const second = makeUser(2, 20, 'leaf-edge-1')
      users.push(second)
      await NatsAuthService.revokeStaleLeafUsersForFog(fog, [], transaction)

      const revocations = revocationsOf(accounts[1].jwt)
      expect(revocations).to.have.property(first.publicKey)
      expect(revocations).to.have.property(second.publicKey)
    })

    it('revokes a user left from an older agent name, even in a kept account', async () => {
      const old = makeUser(1, 10, 'leaf-old-name')
      users.push(old)

      const count = await NatsAuthService.revokeStaleLeafUsersForFog(fog, [10], transaction)

      expect(count).to.equal(1)
      expect(revocationsOf(accounts[0].jwt)).to.have.property(old.publicKey)
    })

    it('leaves other users alone', async () => {
      users.push(
        makeUser(1, 20, 'leaf-edge-2', 'nats-ms-2'),
        makeUser(2, 20, 'sensor', 'nats-ms-1'),
        makeUser(3, 30, 'leaf-edge-1'),
        makeUser(4, 20, 'leaf-edge-1', null, { isBearer: true, natsUserRuleId: 9 }),
        makeUser(5, 20, 'leaf-edge-1', 'ms-named-leaf', { natsUserRuleId: USER_RULE_ID }),
        makeUser(6, 20, 'leaf-edge-1', 'other-nats-ms')
      )

      const count = await NatsAuthService.revokeStaleLeafUsersForFog(fog, [], transaction)

      expect(count).to.equal(0)
      expect(users).to.have.length(6)
      expect(NatsAccountManager.update).to.not.have.been.called
      expect(ReconcileOutboxManager.enqueueNats).to.not.have.been.called
    })

    it('deletes a leaf user whose account is already gone', async () => {
      users.push(makeUser(1, 99, 'leaf-edge-1'))

      const count = await NatsAuthService.revokeStaleLeafUsersForFog(fog, [], transaction)

      expect(count).to.equal(1)
      expect(users).to.have.length(0)
      expect(NatsAccountManager.update).to.not.have.been.called
    })

    it('keeps the user row when its creds secret cannot be deleted', async () => {
      users.push(makeUser(1, 20, 'leaf-edge-1'))
      SecretService.deleteSecretEndpoint.rejects(new Error('vault unavailable'))

      let error = null
      try {
        await NatsAuthService.revokeStaleLeafUsersForFog(fog, [], transaction)
      } catch (err) {
        error = err
      }

      expect(error).to.be.an('error')
      expect(users).to.have.length(1)
    })
  })

  describe('deleteLeafSystemArtifactsForFog', () => {
    it('revokes the agent leaf users, including one from an older agent name', async () => {
      const { natsMicroserviceUuid, ...storedFog } = fog
      const leafUser = makeUser(1, 10, 'leaf-edge-1')
      const oldName = makeUser(2, 20, 'leaf-old-name')
      users.push(leafUser, oldName)
      $sandbox.stub(NatsAccountManager, 'delete').resolves()

      await NatsAuthService.deleteLeafSystemArtifactsForFog(storedFog, transaction)

      expect(natsMicroserviceUuid).to.equal('nats-ms-1')
      expect(users).to.have.length(0)
      expect(revocationsOf(accounts[0].jwt)).to.have.property(leafUser.publicKey)
      expect(revocationsOf(accounts[1].jwt)).to.have.property(oldName.publicKey)
    })
  })

  describe('leaf creds build', () => {
    it('revokes all leaf users when the leaf has no upstream', async () => {
      users.push(makeUser(1, 10, 'leaf-edge-1'))
      $sandbox.stub(NatsConnectionManager, 'findAllWithNats').resolves([])

      await NatsService._buildLeafCredsConfigMap(fog, { id: 5, isLeaf: true }, transaction)

      expect(users).to.have.length(0)
      expect(Object.keys(revocationsOf(accounts[0].jwt))).to.have.length(1)
      expect(ReconcileOutboxManager.enqueueNats).to.have.been.calledOnce
      expect(ReconcileOutboxManager.enqueueNats.firstCall.args[0]).to.include({ reason: 'account-created', applicationId: 1 })
    })
  })
})
