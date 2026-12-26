'use strict'

/**
 * Which updates recreate a microservice container, against a real SQLite database.
 *
 * Skipped in default `npm test` unless RUN_INTEGRATION=1 (full DB migrate + init).
 *
 *   RUN_INTEGRATION=1 npm run test:integration:microservice-rebuild
 */

const { expect } = require('chai')

describe('microservice rebuild sqlite integration', function () {
  this.timeout(60000)

  const appName = 'rebuild-app'

  let harness
  let runTx
  let fog

  before(function () {
    if (process.env.RUN_INTEGRATION !== '1') {
      this.skip()
    }
  })

  before(async function () {
    const { createFirstFogSqliteHarness, driveReconcileUntilReady } = require('../../support/first-fog-sqlite-harness')
    harness = await createFirstFogSqliteHarness()

    const { runInTransaction, PRIORITY_INTERACTIVE } = require('../../../src/helpers/transaction-runner')
    runTx = (fn) => runInTransaction(fn, { priority: PRIORITY_INTERACTIVE, label: 'integration.microserviceRebuild' })

    fog = await runTx((transaction) => require('../../../src/services/iofog-service').createFogEndPoint({
      name: 'hub-rebuild',
      host: '127.0.0.1',
      archId: 1,
      containerEngine: 'edgelet'
    }, false, transaction))

    // NATS access needs the NATS server of the agent
    const FogPlatformStatusManager = require('../../../src/data/managers/fog-platform-status-manager')
    await driveReconcileUntilReady(fog.uuid, {
      drainOnce: require('../../../src/jobs/reconcile-outbox-drainer-job').drainOnce,
      processNextFogTask: require('../../../src/jobs/platform-reconcile-worker-job').processNextFogTask,
      getStatus: (uuid) => FogPlatformStatusManager.getParsedStatus(uuid)
    })
  })

  after(async function () {
    if (harness) {
      await harness.teardown()
    }
  })

  const full = {
    hostNetworkMode: false,
    isPrivileged: false,
    pidMode: 'host',
    ipcMode: 'host',
    cpuSetCpus: '0',
    memoryLimit: 256,
    annotations: { team: 'edge', tier: 'one' },
    capAdd: ['NET_ADMIN', 'SYS_TIME'],
    capDrop: ['MKNOD'],
    ports: [{ internal: 80, external: 18080 }, { internal: 53, external: 15353, protocol: 'udp' }],
    volumes: [{ hostDestination: 'data', containerDestination: '/data', accessMode: 'rw', type: 'volume' }],
    commands: ['serve', '--port', '80', '--port'],
    env: [{ key: 'A', value: '1' }, { key: 'EMPTY', value: '' }, { key: 'B', value: 2 }],
    extraHosts: [{ name: 'db', address: '10.0.0.1' }],
    healthCheck: { test: ['CMD', 'true'], interval: 10 },
    runAsUser: '1000',
    runAsGroup: '1000',
    supplementalGroups: [20, 10],
    readOnlyRootFilesystem: true,
    platform: 'linux/amd64',
    cdiDevices: ['vendor.com/gpu=0'],
    sysctls: { 'net.ipv4.tcp_syncookies': '1' },
    ulimits: { nofile: { soft: 1024, hard: 1048576 } },
    cpus: 0.5,
    memoryReservation: 128,
    memorySwap: 512,
    shmSize: 64,
    devices: [{ hostPath: '/dev/null', containerPath: '/dev/x' }],
    tmpfs: [{ containerPath: '/scratch', size: 16 }],
    workingDir: '/srv',
    entrypoint: ['/bin/sh', '-c']
  }

  function appYaml (containers, natsAccess) {
    return JSON.stringify({
      apiVersion: 'iofog.org/v3',
      kind: 'Application',
      metadata: { name: appName },
      spec: {
        natsConfig: { natsAccess },
        microservices: Object.entries(containers).map(([name, container]) => ({
          name,
          agent: { name: 'hub-rebuild' },
          images: { registry: 1, x86: 'nginx:1' },
          config: {},
          natsConfig: { natsAccess },
          container
        }))
      }
    })
  }

  const without = (container, key) => {
    const copy = { ...container }
    delete copy[key]
    return copy
  }

  async function deploy (containers, natsAccess = false) {
    const ApplicationService = require('../../../src/services/application-service')
    const { parseAppFile } = require('../../../src/services/yaml-parser-service')
    const data = await parseAppFile(appYaml(containers, natsAccess))
    await runTx(async (transaction) => {
      const ApplicationManager = require('../../../src/data/managers/application-manager')
      if (await ApplicationManager.findOne({ name: appName }, transaction)) {
        await ApplicationService.updateApplicationEndPoint(data, appName, false, transaction)
      } else {
        await ApplicationService.createApplicationEndPoint({ ...data, isActivated: true }, false, transaction)
      }
    })
  }

  /** Reads the list as the agent does, which also clears the rebuild flags. */
  async function agentPoll () {
    const AgentService = require('../../../src/services/agent-service')
    const FogManager = require('../../../src/data/managers/iofog-manager')
    return runTx(async (transaction) => {
      const row = await FogManager.findOne({ uuid: fog.uuid }, transaction)
      const { microservices } = await AgentService.getAgentMicroservices(row, transaction)
      return Object.fromEntries(microservices
        .filter((microservice) => microservice.application === appName)
        .map((microservice) => [microservice.name, microservice]))
    })
  }

  const rebuildFlags = (microservices) => Object.fromEntries(
    Object.entries(microservices).map(([name, microservice]) => [name, microservice.rebuild])
  )

  beforeEach(async function () {
    await deploy({ full, minimal: {}, commands: { commands: ['run'] } })
    await agentPoll()
  })

  it('recreates nothing when the same application is deployed again', async function () {
    const before = await agentPoll()
    await deploy({ full, minimal: {}, commands: { commands: ['run'] } })
    const after = await agentPoll()
    expect(rebuildFlags(after)).to.deep.equal({ full: false, minimal: false, commands: false })
    expect(JSON.stringify(after.full)).to.equal(JSON.stringify(before.full))
  })

  it('hands a changed config to the agent without recreating the microservice', async function () {
    const MicroservicesService = require('../../../src/services/microservices-service')
    const { full: { uuid } } = await agentPoll()
    await runTx((transaction) => MicroservicesService.updateMicroserviceEndPoint(
      uuid, { config: '{"a":1}', commands: full.commands }, false, transaction
    ))
    const microservices = await agentPoll()
    expect(rebuildFlags(microservices).full).to.equal(false)
    expect(microservices.full.config).to.equal('{"a":1}')
  })

  it('recreates microservices once when they get NATS access, and not on the next deploy', async function () {
    const containers = { full, minimal: {}, commands: { commands: ['run'] } }
    const natsKeys = ['NATS_CREDS_PATH', 'NATS_CA_PATH', 'NATS_SERVER_URL']

    await deploy(containers, true)
    const enabled = await agentPoll()
    expect(rebuildFlags(enabled)).to.deep.equal({ full: true, minimal: true, commands: true })
    expect(enabled.full.env.map((it) => it.key)).to.include.members([...natsKeys, 'A'])

    await deploy(containers, true)
    const again = await agentPoll()
    expect(rebuildFlags(again)).to.deep.equal({ full: false, minimal: false, commands: false })
    expect(JSON.stringify(again.full)).to.equal(JSON.stringify({ ...enabled.full, rebuild: false }))

    await deploy({ ...containers, minimal: { env: [{ key: 'NEW', value: 'x' }] } }, true)
    const changed = await agentPoll()
    expect(rebuildFlags(changed)).to.deep.equal({ full: false, minimal: true, commands: false })
    expect(changed.minimal.env.map((it) => it.key)).to.have.members([...natsKeys, 'NEW'])
    expect(changed.minimal.volumeMappings).to.have.length(3)

    await deploy(containers, false)
    const disabled = await agentPoll()
    expect(rebuildFlags(disabled)).to.deep.equal({ full: true, minimal: true, commands: true })
    expect(disabled.full.env.map((it) => it.key)).to.deep.equal(['A', 'EMPTY', 'B'])
  })

  it('keeps a mount of the NATS CA at a path that the user chose', async function () {
    const mount = { hostDestination: 'nats-client-ca', containerDestination: '/app/ca', accessMode: 'ro', type: 'volumeMount' }
    const paths = (microservice) => microservice.volumeMappings.map((it) => it.containerDestination)
    await deploy({ full, minimal: {} }, true)
    await agentPoll()

    await deploy({ full, minimal: { volumes: [mount] } }, true)
    const added = await agentPoll()
    expect(rebuildFlags(added)).to.deep.equal({ full: false, minimal: true })
    expect(paths(added.minimal)).to.include('/app/ca')

    await deploy({ full, minimal: { volumes: [mount] } }, true)
    expect(rebuildFlags(await agentPoll())).to.deep.equal({ full: false, minimal: false })

    await deploy({ full, minimal: {} }, true)
    const removed = await agentPoll()
    expect(rebuildFlags(removed)).to.deep.equal({ full: false, minimal: true })
    expect(paths(removed.minimal)).to.not.include('/app/ca')
  })

  it('recreates only the microservice that changed', async function () {
    await deploy({ full, minimal: { env: [{ key: 'NEW', value: 'x' }] }, commands: { commands: ['run'] } })
    expect(rebuildFlags(await agentPoll())).to.deep.equal({ full: false, minimal: true, commands: false })
  })

  it('keeps a requested rebuild when the same application is deployed again before the agent reads it', async function () {
    const changed = { full, minimal: {}, commands: { commands: ['run', 'faster'] } }
    await deploy(changed)
    await deploy(changed)
    expect(rebuildFlags(await agentPoll())).to.deep.equal({ full: false, minimal: false, commands: true })
  })

  it('recreates a microservice that moves to another agent', async function () {
    const MicroservicesService = require('../../../src/services/microservices-service')
    const MicroserviceManager = require('../../../src/data/managers/microservice-manager')
    const { minimal: { uuid } } = await agentPoll()
    const target = await runTx((transaction) => require('../../../src/services/iofog-service').createFogEndPoint({
      name: 'other-rebuild',
      host: '127.0.0.2',
      archId: 1,
      containerEngine: 'edgelet'
    }, false, transaction))
    await runTx((transaction) => MicroservicesService.updateMicroserviceEndPoint(
      uuid, { iofogUuid: target.uuid }, false, transaction
    ))
    const moved = await runTx((transaction) => MicroserviceManager.findOne({ uuid }, transaction))
    expect(moved.iofogUuid).to.equal(target.uuid)
    expect(moved.rebuild).to.equal(true)
  })

  const changes = {
    pidMode: '',
    ipcMode: '',
    cpuSetCpus: '0-1',
    memoryLimit: 512,
    annotations: { team: 'core' },
    capAdd: ['NET_ADMIN'],
    capDrop: [],
    ports: [{ internal: 80, external: 18080 }, { internal: 53, external: 15353, protocol: 'tcp' }],
    volumes: [{ hostDestination: 'data', containerDestination: '/data', accessMode: 'ro', type: 'volume' }],
    commands: ['serve', '--port', '--port', '80'],
    env: [{ key: 'A', value: '1' }, { key: 'B', value: '3' }],
    extraHosts: [{ name: 'db', address: '10.0.0.2' }],
    runAsUser: '1001',
    runAsGroup: '1001',
    supplementalGroups: [10],
    readOnlyRootFilesystem: false,
    platform: 'linux/arm64',
    cdiDevices: ['vendor.com/gpu=1'],
    sysctls: { 'net.ipv4.tcp_syncookies': '0' },
    ulimits: { nofile: { soft: 1024, hard: 4096 } },
    cpus: 0.75,
    memoryReservation: 64,
    memorySwap: 1024,
    shmSize: 32,
    devices: [{ hostPath: '/dev/null', containerPath: '/dev/x', permissions: 'r' }],
    tmpfs: [{ containerPath: '/scratch', size: 32 }],
    workingDir: '/opt',
    entrypoint: ['/bin/sh'],
    healthCheck: { test: ['CMD', 'false'], interval: 10 }
  }

  Object.entries(changes).forEach(([field, value]) => {
    it(`recreates the microservice when ${field} changes`, async function () {
      await deploy({ full: { ...full, [field]: value }, minimal: {}, commands: { commands: ['run'] } })
      expect(rebuildFlags(await agentPoll())).to.deep.equal({ full: true, minimal: false, commands: false })
    })
  })

  ;['env', 'ports', 'volumes', 'extraHosts', 'capAdd'].forEach((field) => {
    it(`recreates the microservice when ${field} is removed`, async function () {
      await deploy({ full: without(full, field), minimal: {}, commands: { commands: ['run'] } })
      const microservices = await agentPoll()
      expect(rebuildFlags(microservices)).to.deep.equal({ full: true, minimal: false, commands: false })
    })
  })
})
