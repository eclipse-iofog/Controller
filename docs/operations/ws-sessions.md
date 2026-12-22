---
title: Exec and log sessions
description: Run Controller exec and log WebSocket sessions behind a proxy, across replicas and through a shutdown. Limits, relay backends, keepalive and metrics.
audience: operator
---

# Exec and log sessions

This page covers the WebSocket sessions the Controller opens for an exec shell and for a log stream. It is for operators who run the Controller behind an ingress, with more than one replica, or both. The keys it names are in [Controller configuration](../controller-config.md#websocket).

## How a session works

A session joins two WebSockets on the API port. The user side carries a bearer token. The node side is Edgelet, which authenticates with its node token.

1. The user opens a WebSocket. The Controller records a pending session and sets a change flag for the node.
2. Edgelet reads the flag, lists its pending sessions and opens its own WebSocket for each one.
3. The Controller relays frames between the two sockets until one side closes.

| Session | User route | Node route |
| --- | --- | --- |
| Exec into a microservice | `/api/v3/microservices/exec/{uuid}` | `/api/v3/agent/exec/microservice/{uuid}/{sessionId}` |
| Exec into a system microservice | `/api/v3/microservices/system/exec/{uuid}` | Same as above |
| Microservice logs | `/api/v3/microservices/{uuid}/logs` | `/api/v3/agent/logs/microservice/{uuid}/{sessionId}` |
| System microservice logs | `/api/v3/microservices/system/{uuid}/logs` | Same as above |
| Node logs | `/api/v3/iofog/{uuid}/logs` | `/api/v3/agent/logs/iofog/{uuid}/{sessionId}` |

To open a shell on the node itself, call `POST /api/v3/iofog/{uuid}/exec` first. The Controller deploys a debug system microservice on the node. Then open an exec session on that microservice with the system exec route. `DELETE /api/v3/iofog/{uuid}/exec` removes it.

RBAC resources: `execSessions` and `logs` for application microservices, `systemExecSessions` and `systemLogs` for system microservices. See [RBAC reference](../rbac-reference.md).

## Limits

| Limit | Default | Key |
| --- | --- | --- |
| Exec sessions per microservice | 5 | `execMaxConcurrentPerResource` |
| Time an exec session waits for the node | 60 seconds | `execPendingTimeoutMs` |
| Longest exec session | 8 hours | `execMaxDurationMs` |
| Log sessions per microservice or node | 5 | `logMaxConcurrentPerResource` |
| Time a log session waits for the node | 120 seconds | `logPendingTimeoutMs` |
| Idle log session | 2 hours | `logIdleTimeoutMs` |
| Lines in a log tail | 5,000 | `logTailMaxLines` |
| Open WebSockets per client address | 10 | `security.maxConnectionsPerIp` |
| New WebSockets per client address per minute | 60 | `security.maxRequestsPerMinute` |

The session keys sit under `server.webSocket.session`, the security keys under `server.webSocket.security`. The Controller relays log lines live and doesn't store them. It records connect and disconnect as audit events.

`server.webSocket.session.replicaMaxConcurrentWs` (500) and `server.webSocket.ha.crossReplicaRequiresAmqp` are in `config.yaml`, but they have no effect. There is no cap on WebSockets per replica. See [WebSocket keys with no effect](../controller-config.md#websocket-keys-with-no-effect).

## Behind a proxy or ingress

- Serve the API over HTTPS. Set `CONTROLLER_PUBLIC_URL` to an `https://` URL and terminate TLS at the ingress or on the Controller (`TLS_*`). Clients then connect with `wss://`.
- Set `TRUST_PROXY` to the number of proxy hops in front of the Controller, or `true` for one hop. The per-address limits then count the client address the proxy forwarded, not the proxy. With `TRUST_PROXY` off, the Controller ignores `X-Forwarded-For`.
- Redact the `token` query parameter in proxy access logs. A browser can't set headers on a WebSocket, so EdgeOps Console sends its bearer token as `?token=`. Without redaction the token lands in your logs.

## More than one replica

When the user and the node reach different replicas, the replicas relay frames between them. `nats.enabled` picks the relay backend once, at startup. Give every replica the same value.

| `nats.enabled` | Relay backend |
| --- | --- |
| `true` (the default) | NATS on the hub. The Controller creates its own NATS account and user, `controller-account` and `controller-user`, which can only use subjects under `controller.relay.v1.` |
| `false` | AMQP queues on the router. Each replica keeps a pool of 8 connections (`server.webSocket.relay.amqp.poolSize`) |

The Controller finds the hub by these addresses, in order:

| Control plane | NATS relay | AMQP relay |
| --- | --- | --- |
| Kubernetes | `nats.{namespace}.svc.cluster.local`, then the hub host | `router.{namespace}.svc.cluster.local`, then the default router host |
| Remote | `nats.default.svc.bridge.local`, then the hub host | `router.default.svc.bridge.local`, then the default router host |

The NATS relay uses the hub client port, `4222` by default, over TLS. It checks the server with the `default-nats-local-ca` certificate authority. The AMQP relay uses the router messaging port, `5671` by default.

When the relay backend is down, the Controller closes a new cross-replica session with code `1013` and the reason `Relay unavailable for cross-replica session`. Set `server.webSocket.ha.failFastOnRouterUnavailable` to `false` to skip that check. A session whose user and node reach the same replica doesn't need the relay.

## Shutdown

On `SIGTERM` the Controller drains sessions for up to `drainTimeoutMs` (30 seconds by default):

1. It refuses new WebSockets.
2. It closes sessions with code `1001` and the reason `Server draining`.
3. It deletes the session records and stops the relay.

On Kubernetes, give the pod a grace period longer than the drain timeout:

```yaml
spec:
  template:
    spec:
      terminationGracePeriodSeconds: 45
      containers:
        - name: controller
          lifecycle:
            preStop:
              exec:
                command: ["/bin/sh", "-c", "sleep 5"]
          env:
            - name: WS_DRAIN_TIMEOUT_MS
              value: "30000"
```

## Keepalive

The Controller sends a WebSocket ping on every socket every `pingInterval` (30 seconds by default). This keeps quiet sessions open through proxies and Edgelet read deadlines. It doesn't close a socket that misses a pong.

A browser can't send WebSocket pings. EdgeOps Console exec terminals send a `CONTROL` message with the payload `keepalive` instead, and the Controller echoes it back. Log sessions receive only and rely on the ping.

## Metrics

With `ENABLE_TELEMETRY=true` the Controller exports these OpenTelemetry metrics:

| Metric | Type | Meaning |
| --- | --- | --- |
| `ws_exec_sessions_active` | Up-down counter | Open exec sessions on this replica |
| `ws_log_sessions_active` | Up-down counter | Open log sessions on this replica |
| `ws_pending_pairings` | Up-down counter | Exec sessions waiting for the other side |
| `ws_pairing_duration_ms` | Histogram | Time for an exec session to go from pending to active |
| `ws_amqp_publish_errors` | Counter | Failed AMQP relay sends |
| `ws_amqp_session_saturated` | Counter | AMQP relay overflow or publish backpressure events |
| `ws_router_pool_connections` | Gauge | Healthy AMQP relay connections on this replica |
| `ws_router_pool_unsettled` | Gauge | AMQP relay messages not yet settled |
