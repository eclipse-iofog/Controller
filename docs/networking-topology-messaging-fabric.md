---
title: NATS topology
description: How the Controller builds the NATS fabric for each node, with server and leaf roles, upstream links, certificates and config.
audience: operator
---

# NATS topology

The messaging fabric is NATS, and it is secure by default. An Edgelet agent joins it when you declare the node and its NATS role. Controller creates the NATS system microservice, the certificate authorities, the certificates, the server or leaf config, and the upstream links. Operator JWT authentication, TLS on leaf and cluster links, TLS on MQTT, and encrypted JetStream are on by default. You do not run `nsc`, copy a server config, or place credentials on the node by hand.

How application and microservice clients get accounts, user JWTs, and creds is in [nats-access.md](nats-access.md). Rule fields are in [nats-rules.md](nats-rules.md). This document is how the NATS topology itself is built.

---

## What you declare

An agent needs a name, an architecture, and a host. The NATS role defaults to `leaf`. A leaf is a node that runs workloads and connects inward to the NATS servers. That is the usual Edgelet node.

```yaml
name: plant-a
archId: 1
host: 203.0.113.10
natsMode: leaf
```

`natsMode` is one of:

| Role | What it is | What the process listens on |
|---|---|---|
| `leaf` | Local NATS. One upstream connection per application account. | Client `4222`, MQTT `8883`, monitor `8222`, and leafnode `7422` |
| `server` | Full server. One cluster with every other server, and it accepts leaf connections. | Those, plus cluster `6222` |
| `none` | No NATS process on this agent | None |

Both `leaf` and `server` publish the full port set on the microservice (`4222`, `6222`, `7422`, `8883`, `8222`). A leaf does not open the cluster listener. It listens on the leafnode port and dials each named upstream on `7422`.

`host` is required unless both the router role and the NATS role are `none`.

`upstreamNatsServers` names an agent uuid, an agent name, or `default-nats-hub`.

On a server that list is not used and is not stored. Every server is connected to every other server, in both directions, and a server is not connected to itself. Cluster routes are those other servers. Naming a leaf in the list is not an error. A later read shows the other servers, not the list that was submitted.

On a leaf the list is the solicit list for one connection per application account. Omit it on create and the leaf attaches to `default-nats-hub` only. After that dial succeeds, leafnode advertise tells the leaf about the other servers. If the hub is down on the first dial, the leaf does not try those other servers unless you named them. Send `[]` and the leaf stores no upstream. Workloads on that node use the local broker only. A later update that omits the field keeps the stored list, including an empty one. Sending the key replaces the list.

A leaf list is all servers or all leaves. Controller rejects a mix of a server and a leaf, a name that is this same node, a cycle, a named leaf that is already upstream of another named leaf, and two leaf parents whose next hops differ. Two leaf parents are accepted when neither is upstream of the other and both have the same upstream destinations, including when both have none. A leaf may name a parent leaf that itself has no upstream. That tree does not gain a connection to the hub.

A system agent must be `natsMode: server`. On a control plane that is not Kubernetes, the first agent in an empty cluster is the system agent. Controller sets `routerMode: interior` and `natsMode: server` on that create, including when the request asked for another role. That node becomes the hub when no hub exists yet.

On Kubernetes the hub is the platform NATS, not an agent. No agent is marked hub. Agents you add are leaves or extra servers. Controller patches those servers into the hub cluster routes and does not replace routes that belong to the `nats-headless` Service. How that hub is installed and how those ConfigMap updates are applied is in [networking-topology-controlplane.md](networking-topology-controlplane.md).

Create stores a platform spec and returns immediately. Provisioning runs in the background and then flags the agent so Edgelet pulls the system microservice.

---

## What Controller builds for `leaf` or `server`

For one agent, reconcile does this without further input:

1. Ensures the certificate authorities and issues this node's server and MQTT certificates.
2. Generates a JetStream encryption key and stores it in a secret.
3. Ensures the NATS operator and the system account. A leaf also gets a leaf system account named `SYS-leaf-{agentName}`.
4. Creates the system application `system-{agentName}` and the `nats` system microservice from the NATS catalog.
5. Renders `server.conf` or `leaf.conf` into ConfigMap `nats-server-conf-{agent}` (key `server.conf`) and mounts it at `/etc/nats/config`.
6. Builds the account-JWT bundle the resolver directory needs, and mounts it.
7. Mounts the TLS secrets and, for a server, the system-user credentials.
8. For a leaf, creates the upstream leaf connections, the per-account leaf users, and a creds ConfigMap.
9. Publishes the NATS ports on the microservice and adds a health check against `http://localhost:8222/healthz?js-enabled-only=true`. It fails when the server does not accept connections or JetStream is off. It does not check streams, consumers or the JetStream leader. For those, call `/healthz` without the parameter: after an application is deleted, that call can fail for up to an hour, until the server purges the application's streams.

The container is not host-networked. Ports are published on the microservice. It receives `NET_RAW` and a service account.

JetStream is on. The file store is the volume `{agentName}-nats-jetstream`, mounted read-write at `/home/runner/data`, and defaults to `10g`. The memory store defaults to `1g` (`jsStorageSize`, `jsMemoryStoreSize`). The store is encrypted with ChaChaPoly. Controller generates 32 random bytes, stores them base64-encoded in secret `nats-jetstream-key-{agent}` field `jsk`, and injects that value as `JETSTREAM_KEY`. The JetStream domain is the Controller namespace on a server, and the agent name on a leaf.

Certificate, ConfigMap, and secret names use the slug of the agent name: lowercase, characters other than letters, digits, and `-` replaced with `-`, at most 48 characters. An agent named `plant-a` stays `plant-a`.

---

## TLS and identity by default

Two certificate authorities are created on first use. Both are self-signed and valid for 60 months.

| CA | Certificate | Hosts | Used for |
|---|---|---|---|
| `nats-site-ca` | `nats-server-{agentName}` | Agent `host`, or `localhost` | Cluster TLS, leafnode TLS, and the certificate a leaf presents upstream |
| `default-nats-local-ca` | `nats-mqtt-server-{agentName}` | Agent `host`, `nats.default.svc.bridge.local`, `localhost` and `127.0.0.1` | Client port and MQTT |

Secrets are mounted at `/etc/nats/certs/{certificateName}/` with `ca.crt`, `tls.crt`, and `tls.key`.

If the certificate lacks a host in this table, or the NATS role crosses `none`, Controller reissues it and flags `volumeMounts`.

What is protected:

| Path | Protection |
|---|---|
| Client port `4222` | Operator mode. Clients authenticate with a user JWT. The hub and system agents require TLS, with the `nats-mqtt-server-{agentName}` certificate. Other agents don't use TLS on this port, which serves clients on the same host. Workload creds are issued automatically. See [nats-access.md](nats-access.md). |
| Cluster (servers) | TLS, `verify: true`, `handshake_first: true` |
| Leafnode listener | TLS, `verify: true`, `handshake_first: true`. Servers and leaves both listen. Advertise is the agent host. |
| Leaf remotes | TLS, `verify: true`, `handshake_first: true`. Each address is `tls://{upstreamHost}:{leafPort}`, and every address for one account sits on one remote. |
| MQTT `8883` | TLS, `handshake_first: true` |
| JetStream disk | ChaChaPoly with a per-node key Controller generates |

There is no shared NATS password and no token in the server config. The operator JWT is written into the config. The operator seed stays in the Controller secret `nats-operator-seed`.

---

## Server config

`natsMode: server` renders `server.conf` (or the no-cluster template when this server is the only cluster member). Controller fills the variables. The shape is:

```text
operator: <operator JWT>
system_account: <SYS public key>

tls: { ca/cert/key from nats-mqtt-server-<name> }   # hub and system agents only

jetstream: {
  store_dir: /home/runner/data
  domain: "<namespace>"
  cipher: chachapoly
  key: "<generated key>"
}

cluster: {
  port: 6222
  advertise: "<agent host>:6222"
  routes: ["nats://<each other server host>:6222"]
  tls: { verify: true, handshake_first: true, ca/cert/key from nats-server-<name> }
}

leafnodes: {
  port: 7422
  advertise: <agent host>
  tls: { verify: true, handshake_first: true, same server certificate }
}

mqtt: {
  port: 8883
  tls: { handshake_first: true, certificate nats-mqtt-server-<name> }
}

resolver: {
  type: full
  dir: /home/runner/nats/jwt
  interval: 2m
}
```

The resolver directory is the account-JWT bundle: the system account, every application with `natsAccess`, and the controller relay account when NATS relay is enabled. On a server that bundle is the shared ConfigMap `iofog-nats-jwt-bundle`, mounted at `/tmp/nats/jwt`. User creds are not in this bundle.

A server also gets a system user (`admin-hub` on the hub, `admin-server-{agent}` on other servers) and mounts that creds file at `/etc/nats/creds`.

`upstreamNatsServers` on a server does not choose peers. Controller stores one connection each way between every pair of servers and none from a server to itself. Cluster `routes` are the other servers' `nats://host:6222` values, taken from that mesh. A peer with no host is skipped. A server with no peers renders the no-cluster template, which has no `cluster` block and no route to itself.

When a server is added or removed, Controller repairs that mesh and reconciles the other servers. The NATS image reloads the new routes. When the `cluster` block appears or disappears, it restarts the server inside the container. On Kubernetes, routes that contain `nats-headless` are left in place and the agent servers are appended.

### Removed servers and JetStream

When an agent with a server is deleted, or changes to `leaf` or `none`, Controller also removes its server from the JetStream cluster. Without that, JetStream keeps counting it when it needs a majority. Controller tries again for 7 days, first after 15 seconds and then up to every 10 minutes. In that time it also removes a server that joins again because its agent was offline.

If deleted agents took the majority away, JetStream has no leader and refuses the removal. Controller then lowers the majority so the remaining servers can elect a leader. It does this only when every server that stays answers, so every missing server is one you deleted. A stream that had most of its replicas on the deleted servers can stay unavailable.

Servers of agents that were deleted before v3.9.7 are not removed by themselves. `nats server report jetstream` with a system user shows them as offline members. After a restart of the cluster it can show only a peer ID in place of the name. Remove such a server by the name of its old agent:

```http
POST /api/v3/nats/hub/peers/remove
Authorization: Bearer <admin-token>

{ "servers": ["old-agent"] }
```

Controller refuses the name of an agent that runs a NATS server now, a hub pod within the replica count, and any server that is online. Without Kubernetes, it refuses the call when the hub is not one of its agents. A name in `notMembers` was not a member, so check its spelling. The call needs a JetStream leader and returns 503 without one. In that case, create an agent with the old name and `natsMode: server`, wait until its `platformStatus` is `Ready`, then delete it. Do this for every old agent that is still counted. Controller then treats them as deleted agents, as described above.

When one server is left, it runs without a cluster. Streams with one replica on that server keep working. NATS doesn't load streams with two or more replicas there. Set `num_replicas` to 1 on those streams before you remove the second-to-last server.

---

## Leaf config and connections

`natsMode: leaf` renders `leaf.conf`. It still runs JetStream, MQTT, the operator, and a resolver. It does not open cluster routes. It listens for child leaves on the leafnode port, with TLS and advertise set to the agent host:

```text
leafnodes: {
  port: 7422
  advertise: <agent host>
  tls: { verify: true, handshake_first: true, certificate nats-server-<name> }
  remotes: [ ... ]
}
```

Each application account is one remote. `urls` is the solicit list: one `tls://{host}:{leafPort}` address per accepted upstream, in the order given, with a repeated name kept once. The leaf dials one address. If that host is down before the first successful dial, it tries the next. It does not hold a connection per address.

```json
{
  "urls": ["tls://203.0.113.1:7422", "tls://203.0.113.2:7422"],
  "account": "<application account public key>",
  "credentials": "/etc/nats/creds/orders/leaf-plant-a.creds",
  "tls": {
    "ca_file": "/etc/nats/certs/nats-server-plant-a/ca.crt",
    "cert_file": "/etc/nats/certs/nats-server-plant-a/tls.crt",
    "key_file": "/etc/nats/certs/nats-server-plant-a/tls.key",
    "verify": true,
    "handshake_first": true,
    "timeout": "3s"
  }
}
```

Controller creates that remote for each non-system application that has `natsAccess` and a microservice on this agent, and for the same kind of application on every leaf below this one. The leaf user is `leaf-{agentName}` inside that application account, with the `default-leaf-user` rule (`LEAFNODE` and `WEBSOCKET`), including when the application has no workload on this agent. A child's `SYS-leaf-*` account stays on the child. The creds files are collected into ConfigMap `nats-leaf-creds-{agent}` and mounted at `/etc/nats/creds`.

The leaf resolver bundle holds this fog's leaf system account (`SYS-leaf-{agentName}`) and those application accounts. It is ConfigMap `nats-jwt-bundle-{agent}`. A parent whose own upstream list is empty still stores the downstream account tokens and does not gain a hub remote.

The JetStream domain stays the agent name on a leaf and the Controller namespace on a server. A stream on the hub is not automatically present on a factory leaf. `GET /api/v3/network-topology/nats/nodes` returns that domain as `jsDomain` on every NATS node. The NATS overview, subgraph, and node detail use the same field. A hub or server reports the Controller namespace. A leaf reports the agent name, or `null` when the agent row is missing.

Omit `upstreamNatsServers` on create and the leaf solicits `default-nats-hub` only. Other servers are learned from advertise after that dial. A hub that is down on the first dial is not replaced by servers you did not name. `[]` is a local broker. A later update that omits the field keeps the stored list. A system agent created before a hub exists starts with no upstreams. Later leaves attach to the hub.

Switching a leaf to a server removes the leaf JWT ConfigMap, the leaf creds ConfigMap, and the leaf system account. Switching a server to a leaf builds those artifacts and stops using cluster routes.

`natsMode: none` deletes the NATS microservice and the leaf system artifacts. The agent no longer runs a broker. Workloads on that agent that still have `natsAccess` are pointed at the hub URL. See [nats-access.md](nats-access.md).

---

## What you do not do by hand

| Manual NATS | Controller, from `natsMode` |
|---|---|
| Install a CA and issue server, MQTT, and leaf certificates | `nats-site-ca` and `default-nats-local-ca`, one server cert and one MQTT cert per agent, remounted when the host changes |
| Write `server.conf` / `leaf.conf`, cluster routes, and leaf remotes | Rendered from the role and the upstream list, updated when servers are added or removed |
| Create an operator, a system account, and a leaf user per site | Operator, `SYS`, per-leaf `SYS-leaf-{agent}`, and `leaf-{agent}` users in each application account |
| Copy account JWTs onto every server | Full resolver bundle, mounted on servers and leaves |
| Choose a JetStream key and turn on encryption | Random key per node, ChaChaPoly, secret-injected |

Declare the agent and the role. `leaf` is already the default. Controller provisions the process, the trust material, and the links.
