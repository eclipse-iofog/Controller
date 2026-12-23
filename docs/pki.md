---
title: Certificates and PKI
description: The Controller's certificate authorities, when it issues router and NATS certificates, and how to import a CA, renew a certificate or rotate NATS.
audience: operator
---

# Certificates and PKI

The Controller issues and stores the TLS certificates for the router and NATS on every node. This page lists its certificate authorities, says when it creates certificates, and covers the manual steps: importing your own CA, renewing a certificate and rotating the NATS operator.

## Certificate authorities

The Controller keeps four certificate authorities for the whole fleet. Each is stored as a TLS secret.

| Secret | Signs |
| --- | --- |
| `default-router-local-ca` | Router messaging certificates (`router-local-server-*`, `router-local-agent-*`) |
| `default-nats-local-ca` | NATS certificates for the client and MQTT ports (`nats-mqtt-*`) |
| `router-site-ca` | Certificates for links between routers |
| `nats-site-ca` | Certificates for links between NATS servers and leaves |

Every node gets certificates signed by these shared authorities. The Controller doesn't create a certificate authority per node. Names such as `router-local-ca-{nodeName}` appear only when the Controller cleans up after an older install.

## When the Controller creates certificates

The Controller doesn't create certificate authorities at startup. It acts when a node is provisioned, when a node's operator host changes, and when a node's router or NATS mode changes to or from `none`. Then it:

1. Creates any missing certificate authority, self-signed and valid for 60 months. A CA you imported first is used as it is. Host and mode changes never rotate a site CA.
2. Creates or replaces the router and NATS certificates the node's modes need. The operator host is the platform spec host when set, otherwise the node host.
3. Puts the operator host on the certificate with the fixed local and bridge names, such as `router.default.svc.bridge.local` and `nats.default.svc.bridge.local`. The NATS client certificate also lists `localhost` and `127.0.0.1`. It doesn't add the node's IP addresses.
4. Updates the certificate secret in place. That raises the version of the volume mount that carries it and sets the `volumeMounts` change flag, so Edgelet loads the new certificate. A new certificate's mount starts at version 1.

A certificate is replaced only when its record is missing, when its host list lacks a name it needs, or when its mode changes to or from `none`. Switching a router between `edge` and `interior`, or NATS between `leaf` and `server`, keeps certificates that already list every name they need. Extra names on a certificate don't cause a new one. A change of node IP address alone doesn't reissue certificates.

A periodic check also finds NATS certificates that lack a name and issues them again, so an upgrade needs no action from you.

Normal node lifecycle needs no manual PKI step.

## Import your own certificate authority

To use your own CA, import it before you add the first node, under one of the four secret names in the table above:

1. Create the secret with `POST /api/v3/secrets`: `type: "tls"`, with the base64-encoded PEM in the data keys `tls.crt` and `tls.key`, and optionally `ca.crt`.
2. Register it with `POST /api/v3/certificates/ca`: `type: "direct"` and `secretName` set to the secret's name.

## Renew a certificate

To renew one certificate before it expires:

```http
POST /api/v3/certificates/{name}/renew
Authorization: Bearer <admin-token>
```

Renewal creates a new key pair and keeps the same signing CA, the volume mounts of the certificate and their links to nodes. The new certificate is valid for five years. Renewal fails if that CA has expired. A CA itself can't be renewed with this call.

To list certificates that expire within a number of days (30 by default):

```http
GET /api/v3/certificates/expiring?days=30
Authorization: Bearer <admin-token>
```

Controller tells every node that mounts the certificate to fetch the new files. The router and NATS load them without a restart. Restart any other microservice that reads its certificate only at startup.

The full certificate API is in [the OpenAPI specification](swagger.yaml), under `/api/v3/certificates`.

## Rotate the NATS operator

The fleet's NATS operator key signs every NATS account JWT. To rotate it and sign all accounts again:

```http
POST /api/v3/nats/operator/rotate
Authorization: Bearer <admin-token>
```

The Controller accepts the request, rotates the operator, signs the accounts again and queues a resolver reconcile. On Kubernetes the reconcile writes the new operator JWT into the `iofog-nats-config` ConfigMap, and the NATS server reloads it without a restart. Node NATS configurations get the same JWT and reload the same way.

## Upgrading from v3.7

There is no in-place PKI migration from v3.7. A v3.7 install used a CA per node; install v3.8 or later on a new database and provision the nodes again.
