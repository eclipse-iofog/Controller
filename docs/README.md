---
title: Controller reference
description: Reference for the Controller, the control plane for Edgelet nodes. Configuration, authentication, RBAC, certificates, networking, messaging and the HTTP API.
audience: operator
---

# Controller reference

The Controller is the control plane for a fleet of Edgelet nodes. These pages describe how it is built, how you configure it and what it does with the objects you send it. They are for operators who install and run the Controller, and for integrators who call its API.

The Controller runs as a container. It serves the REST and WebSocket API on port `51121` and the EdgeOps Console on port `8008`. It stores its state in SQLite, MySQL or PostgreSQL. It supports Edgelet nodes only. The v3.7 field agent is not supported since v3.8.

## Architecture and configuration

- [Controller architecture](architecture.md): processes, API surfaces, background jobs and the Edgelet contract.
- [Controller configuration](controller-config.md): every configuration key, its default and its environment variable.

## Authentication and access

- [OIDC configuration](oidc-configuration.md): embedded and external sign-in, login flows and token lifetimes.
- [External OIDC client setup](external-oidc-client-setup.md): the client to register at your identity provider.
- [External OIDC providers](external-oidc-providers.md): groups, roles and recipes for Keycloak, Microsoft Entra ID, Okta and Auth0.
- [RBAC reference](rbac-reference.md): system roles, custom roles, bindings and the route catalog.
- [Certificates and PKI](pki.md): the fleet certificate authorities, automatic issue and manual renewal.

## Networking and messaging

- [Control plane topology](networking-topology-controlplane.md): how the default router and the NATS hub are created on Kubernetes and on a remote control plane.
- [Router topology](networking-topology-service-interconnection.md): how router roles, links and certificates are built for each node.
- [Service interconnection](service-interconnection.md): publishing a TCP service through the router with `kind: Service`.
- [NATS topology](networking-topology-messaging-fabric.md): how NATS servers, leaves and their links are built for each node.
- [NATS access](nats-access.md): accounts, users and credentials for applications and microservices.
- [NATS rules](nats-rules.md): the `NatsAccountRule` and `NatsUserRule` fields.

## Operations

- [Exec and log sessions](operations/ws-sessions.md): WebSocket sessions behind a proxy, across replicas and during shutdown.

## API

The HTTP API is described in [the OpenAPI specification](swagger.yaml). Routes under `/api/v3/agent/` are for Edgelet nodes. All other routes are for users and automation.
