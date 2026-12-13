---
title: Controller architecture
description: How the Controller is built. Its listeners, startup order, source layout, user and node APIs, background jobs, database profiles and Edgelet contract.
audience: operator
---

# Controller architecture

This page describes the parts of the Controller and how they fit together. It is for operators who run the Controller and for contributors who change it. Configuration keys are in [Controller configuration](controller-config.md).

The Controller manages a fleet of Edgelet nodes. It stores the desired state of nodes, applications, microservices and services. It issues certificates, deploys the router and NATS system microservices to nodes, and checks every user request against RBAC. Edgelet nodes poll the Controller for changes and report their status.

## System context

```mermaid
flowchart TB
  subgraph users [Users and automation]
    Console[EdgeOps Console]
    CLI[CLI and API clients]
  end

  subgraph controller [Controller container]
    API["REST and WebSocket API, port 51121"]
    ConsoleSrv["EdgeOps Console files, port 8008"]
    DB[(SQLite, MySQL or PostgreSQL)]
    API --> DB
  end

  subgraph edge [Edgelet nodes]
    EL[Edgelet]
    MS[System microservices and workloads]
    EL --> MS
  end

  Console -->|Bearer JWT| API
  CLI -->|Bearer JWT| API
  EL -->|Node token, /api/v3/agent/| API
```

| Part | Role |
| --- | --- |
| Controller API | User routes under `/api/v3/`, the node API under `/api/v3/agent/`, and the embedded OIDC issuer under `/oidc` when `AUTH_MODE` is `embedded` |
| EdgeOps Console | Static web app served from `EDGEOPS_CONSOLE_PATH`. It reads `controller-config.js`, which the Controller writes at startup |
| Edgelet | Node agent and container runtime. It polls the Controller for configuration, microservices and change flags, and reports status |
| System microservices | The router, NATS and, on a remote control plane, the Controller itself. Edgelet runs them on nodes like any other microservice |

The Controller ships as a container image for amd64 and arm64.

## Listeners

| Listener | Default port | Environment variable | Serves |
| --- | --- | --- | --- |
| API | `51121` | `API_PORT`, or `SERVER_PORT` | REST, WebSocket exec and logs, OIDC routes |
| EdgeOps Console | `8008` | `CONSOLE_PORT` | Console static files |

Both listeners use TLS when the `TLS_*` variables are set. See [Controller configuration](controller-config.md#server).

## Startup

At startup the Controller:

1. Loads its configuration and starts OpenTelemetry.
2. Connects to the secret store, when one is configured, and to the database.
3. Prepares the session secret, OIDC and the session store.
4. In embedded mode, creates or updates the bootstrap admin and starts the embedded issuer.
5. Registers the routes in `src/routes/` and the jobs in `src/jobs/`.
6. Writes `controller-config.js` into the console folder.
7. Opens the API and console listeners.

The Controller doesn't create certificate authorities at startup. It creates them when the first node needs them. See [Certificates and PKI](pki.md).

## Source layout

| Module | Path | Responsibility |
| --- | --- | --- |
| Server | `src/server.js`, `src/init.js`, `src/daemon.js` | Process entry, the two listeners, middleware order, job scheduler |
| Routes | `src/routes/` | Route table: method, path, middleware |
| Controllers | `src/controllers/` | Request handlers: validate input, call services, shape responses |
| Services | `src/services/` | Business logic, change tracking, reconcile |
| Schemas | `src/schemas/` | Request validation |
| Data | `src/data/models/`, `managers/`, `migrations/`, `seeders/` | Sequelize persistence for SQLite, MySQL and PostgreSQL |
| Config | `src/config/` | `config.yaml`, environment mapping, OIDC, RBAC route catalog, build flavour |
| RBAC | `src/lib/rbac/`, `src/config/rbac-resources.yaml` | Subject extraction and route authorization |
| Node API | `src/routes/agent.js`, `src/services/agent-service.js` | The protocol Edgelet speaks |
| WebSocket | `src/websocket/` | Exec and log sessions |
| Jobs | `src/jobs/` | Periodic work: status, reconcile, cleanup |
| Certificates | `src/services/certificate-service.js` | Certificate authorities and certificates for the router and NATS |
| CLI | `src/cli/` | The `iofog-controller` command |
| Secret store | `src/vault/` | Optional external secret backends |
| API specification | `docs/swagger.yaml` | OpenAPI description of `/api/v3/` |

## API surfaces

The API port serves two kinds of client, with different authentication.

### User API

EdgeOps Console, the CLIs and your automation call the user API with an OIDC bearer token. Every route except a few public ones is checked against RBAC. See [RBAC reference](rbac-reference.md).

| Area | Route prefix |
| --- | --- |
| Status and architectures | `/api/v3/live`, `/api/v3/status`, `/api/v3/architectures/` (public) |
| Nodes | `/api/v3/iofog` |
| Applications | `/api/v3/application` |
| Microservices and catalog | `/api/v3/microservices`, `/api/v3/catalog` |
| Networking | `/api/v3/router`, `/api/v3/nats`, `/api/v3/tunnel`, `/api/v3/services`, `/api/v3/network-topology` |
| RBAC | `/api/v3/roles`, `/api/v3/rolebindings` |
| Users and auth | `/api/v3/user`, `/api/v3/users`, `/api/v3/auth` |
| Secrets and configuration | `/api/v3/secrets`, `/api/v3/configmaps`, `/api/v3/registries` |
| Certificates | `/api/v3/certificates` |

The browser signs in through `GET /api/v3/user/oauth/authorize`. A CLI signs in with `POST /api/v3/user/login`. See [OIDC configuration](oidc-configuration.md).

### Node API

Edgelet calls the routes under `/api/v3/agent/`. These routes don't use OIDC. A node proves its identity with a token signed by the key pair it received at provisioning.

| Group | Routes | Purpose |
| --- | --- | --- |
| Lifecycle | `POST provision`, `POST deprovision`, `PUT status` | Register the node and report its status |
| Configuration | `GET` and `PATCH config`, `GET config/changes` | Read and push node configuration, read change flags |
| Workloads | `GET microservices`, `GET volumeMounts`, `GET models`, `GET knowledge`, `GET runtimeClasses` | Read what the node must run |
| Control plane | `POST controller/register` | A system node registers its Controller microservice |
| Sessions | `exec/sessions`, `logs/sessions`, WebSocket routes | Exec and log sessions |
| Supporting | `GET version`, `GET registries`, `GET tunnel`, `GET cert` | Upgrades, registries, tunnels, certificates |

Request and response shapes are in [the OpenAPI specification](swagger.yaml).

## Background jobs

Each job in `src/jobs/` runs on every Controller replica. Jobs that claim work from a table use database locks, so two replicas don't process the same task.

| Job | What it does |
| --- | --- |
| `fog-status-job.js` | Marks a node `UNKNOWN` when it misses status reports. Its running microservices become `UNKNOWN` with CPU and memory at 0. It doesn't delete microservices |
| `stopped-app-status-job.js` | Sets microservices of a stopped application to `STOPPED` when they still report another status |
| `controller-heartbeat-job.js` | Records that this Controller replica is alive |
| `controller-cleanup-job.js` | Removes records of Controller replicas that stopped sending heartbeats |
| `fog-token-cleanup-job.js` | Removes expired node tokens |
| `event-cleanup-job.js` | Deletes audit events older than the retention period |
| `platform-reconcile-worker-job.js` | Claims and runs node platform tasks and service tasks |
| `fog-platform-sweep-job.js` | Finds nodes and services whose platform state drifted, and queues them again |
| `nats-reconcile-worker-job.js` | Rebuilds NATS account bundles and credentials |
| `reconcile-outbox-drainer-job.js` | Turns outbox rows into reconcile tasks |
| `ws-session-reconcile-job.js` | Cleans up exec and log session records |

### Reconcile queues

A request that changes a node or a service returns before the router, NATS and Kubernetes changes are made. The Controller writes the change and a task in one transaction. Workers then apply the task.

| Queue | Table | Work |
| --- | --- | --- |
| Node platform | `FogPlatformReconcileTasks` | Router and NATS instances, certificates, system microservices, and the TCP bridges each node needs for services |
| Service platform | `ServicePlatformReconcileTasks` | Hub connector and listener, Kubernetes Service, router ConfigMap. Queues node tasks when a service's tags change |
| NATS resolver | `NatsReconcileTasks` | Account JWT bundles and user credentials |

A node shows its progress in `platformStatus` (`phase`, `generation`, `lastError`) on `GET /api/v3/iofog/{uuid}`. A service shows `provisioningStatus`. To retry by hand, call `POST /api/v3/iofog/{uuid}/reconcile` or `POST /api/v3/services/{name}/reconcile`.

## Exec and log sessions

A user opens a WebSocket for an exec shell or a log stream. The Controller records a pending session and sets a change flag. Edgelet reads the flag, opens its own WebSocket for that session, and the Controller relays frames between the two.

When the user and the node reach different Controller replicas, the replicas relay frames through NATS or through the router. Limits, proxy settings and shutdown behaviour are in [Exec and log sessions](operations/ws-sessions.md).

## Edgelet contract

The Controller and Edgelet share the node API under `/api/v3/agent/`. Deploy a Controller and an Edgelet release from the same release line. Edgelet keeps the full description of the contract. The points below are the ones operators meet most often.

- Provisioning sends the provisioning key, the architecture (`type`) and optionally the container engine (`engine`). The Controller stores the engine as `containerEngine` and returns a node uuid and a private key.
- The node polls `GET /api/v3/agent/config/changes`. The flags are `config`, `version`, `reboot`, `deleteNode`, `microserviceList`, `microserviceConfig`, `registries`, `tunnel`, `prune`, `routerChanged`, `volumeMounts`, `execSessions`, `models`, `runtimeClasses`, `microserviceModels`, `knowledge` and `microserviceKnowledge`.
- Each entry of `GET /api/v3/agent/microservices` carries `isRouter`, `isNats` and `isController`, and `supplementalGroups` (always present, `[]` when empty).
- On a system node, Edgelet registers its Controller microservice with `POST /api/v3/agent/controller/register`. The Controller stores it in the application `system-{nodeName}` with `isController: true`. Users can't delete it.
- Microservice `volumeMappings` of `type: volume` accept `scope: private` (the default) or `scope: shared`. A shared volume is shared by name across that node. Edgelet reclaims volumes; the Controller doesn't prune them.
- Models (`/api/v3/models`) and knowledge (`/api/v3/knowledge`) are linked to nodes. A node reads only the rows linked to it.
- Microservice service accounts use roles in the API group `edgelet.iofog.org/v1`. See [RBAC reference](rbac-reference.md#edgelet-service-account-roles).

<!-- TODO(verify): the provision schema (src/schemas/agent.js) accepts `type` 0 to 2, while architectures 3 (riscv64) and 4 (arm) exist. Engineer to confirm whether riscv64 and arm nodes can provision. -->

## Database

The Controller supports SQLite, MySQL and PostgreSQL. Every write runs in a real database transaction.

| Database | Replicas | Notes |
| --- | --- | --- |
| SQLite | 1 | One connection with a priority write queue: requests from users and nodes go before background work. Use WAL mode and a persistent volume for the database file and its `-wal` and `-shm` files |
| MySQL or PostgreSQL | 1 or more | Connection pool. Workers claim tasks with `FOR UPDATE SKIP LOCKED`. Needed for more than one replica |

The Controller logs a warning when a SQLite deployment has more nodes than `settings.sqliteEnterpriseFogWarningThreshold` (50 by default). Run more than one replica only with MySQL or PostgreSQL.

A new database starts from the current schema. There is no migration from a v3.7 database.

## Authentication modes

| Mode | Setting | Issuer |
| --- | --- | --- |
| Embedded | `AUTH_MODE=embedded` | The Controller, at `{CONTROLLER_PUBLIC_URL}/oidc` |
| External | `AUTH_MODE=external` | Your identity provider, at `OIDC_ISSUER_URL` |

See [OIDC configuration](oidc-configuration.md).
