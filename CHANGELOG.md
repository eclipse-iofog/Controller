# Changelog

## [Unreleased]

### Added

- **NATS account deletion** — when an application is deleted or its NATS access is turned off, Controller signs an operator delete claim for the account before it deletes the account. The claim goes into every resolver bundle as `<account public key>.delete-claim` for 30 days, for the NATS server to apply on `$SYS.REQ.CLAIMS.DELETE`. The resolver templates set `allow_delete: true`, so the server locks the account out without a restart and keeps a tombstone that refuses older JWTs for it. Changing `allow_delete` cannot be reloaded, so each NATS server restarts once after the upgrade. An account key that leaves a bundle with no account row behind it also gets a claim, which covers accounts deleted before this release. Operator rotation re-signs stored claims. An account that only leaves one agent gets no claim.
- **Database schema 3.9.7** — adds the `NatsAccountDeleteClaims` table on SQLite, MySQL and PostgreSQL. A fresh install now applies the 3.9.4 baseline and then every later version; it used to stop after the baseline.

- **TLS on the NATS client port** — the NATS server on a system agent requires TLS on port 4222. It uses the agent's MQTT certificate, which now also lists `localhost` and `127.0.0.1`. An application on a system agent, or one that connects to the hub, must trust the CA in `NATS_CA_PATH`. The client port of other agents is unchanged.
- **NATS CA for microservices** — each microservice with NATS access gets the CA certificate of the NATS servers at `/etc/nats/ca/ca.crt` and its path in `NATS_CA_PATH`. After the upgrade, Controller rebuilds these microservices once to add it.
- **JetStream peer removal** — when an agent with a NATS server is deleted or changes to `leaf` or `none`, Controller removes its server from the JetStream cluster, so JetStream no longer counts it for its majority. If deleted agents took the majority away, Controller lets the remaining servers elect a leader again, but only when all of them answer. `POST /api/v3/nats/hub/peers/remove` removes NATS hub pods after a scale-down on Kubernetes, while the cluster still has a majority. It also removes the servers of agents that were deleted before this release, on every control plane: name each old agent once. It needs the `update` verb on `natsHub`.
- **Signed images with SBOM and provenance** — the release workflow attaches a BuildKit SBOM and SLSA provenance attestation to the pushed image and signs the image index with keyless cosign. Verify with `cosign verify <image>@<digest> --certificate-identity-regexp '^https://github.com/<owner>/Controller/' --certificate-oidc-issuer https://token.actions.githubusercontent.com`.

### Changed

- **Router local AMQP port** — the router’s local AMQP listener (`<agent uuid>-amqp`, port 5672) now binds to `127.0.0.1` instead of all interfaces, matching its documented router-local scope. Anything that connected to it from another container or host must use the TLS messaging port (5671) with a client certificate. Routers created before this version are updated to the loopback binding on upgrade; the stored configuration is rewritten and each router is recreated once to apply it, a brief interruption to the services it carries. After a rollback to an earlier version and a new upgrade, Controller sets the binding again, which can recreate a router a second time.
- **Error responses** — a response with status 500 contains `name` and `message`, as the other error responses do. The `stack` field is gone; Controller writes the stack trace to its log.
- **NATS server URL** — a microservice on an agent without its own NATS server gets a `tls://` URL for the hub in `NATS_SERVER_URL`. The URL of a local server stays `nats://`.
- **NATS relay for exec and log sessions** — Controller connects to the hub over TLS only. On Kubernetes it uses the `nats` Service in place of `nats-server`, so the `nats` Service must expose port 4222 with TLS.
- **NATS route changes** — Controller no longer restarts the `nats` StatefulSet or rebuilds NATS containers when cluster routes change. The NATS image must reload `server.conf` itself, so upgrade it with this release.
- **Agent names on Kubernetes** — Controller refuses to create an agent named `nats-<number>`, or to change one to a NATS server, because the hub pods use these names. An existing server with such a name keeps running, with a warning in its status.
- **Certificate reissue** — Controller issues a router or NATS certificate again when it lacks any host it needs. It used to check only the agent's host.
- **`mysql2` 3.23.1 → 3.27.0** — address GHSA-f763-mv98-7rv9. It affects only a MySQL server that runs with the `NO_BACKSLASH_ESCAPES` SQL mode.
- **`node-forge` ^1.4.5 → ^1.5.0** — address GHSA-4f24-j528-49r3 (CVE-2026-159115) and GHSA-2c5r-wgj8-9fr5. The first affects the check of certificate signatures, which Controller does not do with `node-forge`. The second affects reading certificates: when a PEM text contains a damaged certificate before a valid one, Controller no longer skips the damaged one. OpenSSL and Node.js read it the same way. The release also fixes GHSA-9qhm-wq3j-j774, GHSA-6jp5-wpxx-g65c, GHSA-j9p8-jr9h-jf4f and GHSA-8vcw-c7rf-mfwq in parts that Controller does not use.
- **`ws` 8.23.3 → 8.23.4** — address GHSA-8862-65x6-997w and GHSA-25qv-j4h4-x525. The second affects the WebSocket connections of exec and log sessions. The first affects compressed messages, which the Controller server does not accept.
- **`js-yaml` 4.3.2 → 4.3.3** — address GHSA-2xrw-5p2q-h55j. It affects YAML files that a user sends to Controller.
- **Lockfile refresh** — `koa` 3.2.1 → 3.3.1 (GHSA-hmmp-q352-cg4j, transitive via `oidc-provider`). `@grpc/grpc-js` 1.14.5 → 1.14.6 (GHSA-f596-whhp-79r4) and `tar` 8.1.9 → 8.2.3 (GHSA-q375-c72j-q2hj), in parts that Controller does not use.
- Embedded **EdgeOps Console** default **v1.2.0 → v1.2.2**, which ships `parse5` 8.1.1 for GHSA-wp8c-jm64-5g84 and makes every button readable in the light theme.
- **Test and development tools** — overrides bring `glob` to 14.0.9 (GHSA-3g3m-2fjr-6pw4, GHSA-qxr8-q827-836c) and `minimatch` to 11.0.28 (GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4) in `mocha`, `nyc` and `js-beautify`. The `snyk` CLI still bundles `semver` 7.5.2 (GHSA-rfgr-cjwv-66j6), and no fixed `snyk` release exists. These are development dependencies, which the image does not install.
- **Base images** — digest pins refreshed for `node:24-bookworm` (console-builder and builder) and `ubi9/nodejs-24-minimal`.
- **Database TLS settings** — `DB_USE_SSL` and `DB_SSL_CA` apply to the database in `DB_PROVIDER` and override the configuration file. An empty variable is ignored. With `DB_USE_SSL=true`, Controller does not start if the server has no TLS. With `DB_SSL_CA`, it does not start if the certificate of the server is not from this CA or, for PostgreSQL, does not match the host in `DB_HOST`. The host can be a DNS name or an IP address, and the certificate must contain it. For an IP address, a certificate that contains only `localhost` is no longer enough.
- **Image tag `latest`** — a pre-release, such as `v3.9.5-rc.1`, no longer moves the `latest` tag. Only a release does.

### Fixed

- **Services after an agent update** — a service that uses the default router stays reachable when the agent that runs this router is deployed again or changed. Controller used to remove the service's port from the router unless the agent had a matching service tag, and the port came back only with the next periodic check, up to 15 minutes later. The status of the service stayed `ready`. The same applies to a service that names an agent as its `defaultBridge`. The periodic check now also restores an `external` service that has lost its connector on the default router.
- **Controller upgrade on a node** — Controller now accepts it when Edgelet reports a new image for the Controller microservice after a deploy. Before, it answered with status 400, `Port '51121' is not available`, because it counted the ports of this microservice as taken. It kept the old image, and Edgelet then put the old Controller back. Such a report also no longer makes Edgelet restart the Controller a second time. Upgrade Edgelet first: v1.1.5 and earlier report the new image only once, often while the new Controller is still starting, and then take the old image back.
- **Agent change during its deletion** — a change to an agent that was being deleted could stop the reconcile queue on PostgreSQL. No agent got its router and NATS setup, no deletion finished, and the log repeated `current transaction is aborted` every second, also after a restart. A failing queue entry no longer undoes the work of the others, and entries for an agent that no longer exists are dropped. An installation that is already stuck recovers by itself after the upgrade. `PATCH /api/v3/iofog/{uuid}` now answers with status 409 while the agent is being deleted. Deploy the agent again when it is gone from the agent list. If a deletion failed and the agent stays, delete it again.
- **Agent deletion during a reconcile** — a `DELETE` that arrived while Controller was still setting up the same agent could be lost, and the agent stayed. Controller now deletes the agent, and its status stays `Deleting` until then.
- **Service change during its setup** — deleting or changing a service while Controller was still setting it up could be lost, for example during the wait for a load balancer address. The router entries and the Kubernetes Service of a deleted service then stayed. Controller now handles the new request after the current run.
- **Microservice update** — `PATCH /api/v3/microservices/{uuid}` and `PATCH /api/v3/microservices/system/{uuid}` work without `agentName` or `iofogUuid`, for example with only `images`, and the microservice stays on its agent. They failed with status 500 and changed nothing. The same applies to an update from YAML without `agent.name`, and to an application update that lists a microservice without an agent. Creating a microservice without an agent now fails with status 400 instead of 500.
- **Parallel updates on MySQL, MariaDB and PostgreSQL** — several application updates at the same time, for example from parallel `potctl deploy` runs, no longer block each other until they time out after 15 seconds. Some database reads ran outside their transaction, so a few parallel updates used up all database connections. An update also no longer rewrites the default NATS rules and the service account when nothing changed there. If the database still ends a transaction because of a deadlock, Controller runs it again. Before, the request failed with status 500.
- **NATS setup after an application update** — with MySQL, MariaDB and PostgreSQL, the background work that sets up or removes NATS access now starts after the update is saved. It used to run beside the update and could collide with it. Turning NATS access on for the first time in several applications at once now works for all of them.
- **Rebuild request during an agent's read** — a rebuild that was requested while the agent was reading its microservices could be lost. The agent now gets it with its next read.
- **Port without a protocol** — a YAML with `kind: Microservice` accepts a port without `protocol`, as `kind: Application` does, and uses TCP. `potctl` sends an empty protocol in this case, and Controller refused it. A microservice YAML without `schedule` now gets the default 50 and can be deployed again. It used to get 0, and its next update was refused.
- **Unneeded restarts of microservices** — an update recreates a microservice container only when a value changed. It used to recreate the container as soon as the update contained a field such as commands, environment variables, ports or volumes, even an empty list. A change to one microservice therefore restarted every microservice of an application that was deployed from YAML. Deploying the same YAML again now restarts nothing, so it no longer pulls a new image behind the same tag: use the rebuild request for that. A changed `config` alone does not recreate the container either: the agent hands it to the running one, as it does for `PATCH /api/v3/microservices/{uuid}/config`. A changed health check or log size now recreates the container in every kind of update. A rebuild that the agent has not read yet is no longer lost when another update follows.
- **Changes of an application that did not reach the agent** — an application update, for example `potctl deploy`, could report success without telling the agent about the change. The old container then kept running, or a changed `config` was not handed over. Controller now tells every agent of the application as part of the update.
- **Empty or old files on an agent with MySQL and MariaDB** — an agent could get the volume of a new secret or config map without its content, or the old content of a changed one, and keep it. A microservice then ran, for example, with an empty NATS credentials file. It happened when the change was saved while the agent was reading its volumes. Controller now reads the volumes and their content together, and leaves out a volume whose secret or config map does not exist. The upgrade does not repair a file that is already empty or old: update the secret or config map (the same content is enough), create an immutable config map again, or turn NATS access of the microservice off and on again.
- **Changes saved while the agent reads its changes** — with MySQL, MariaDB and PostgreSQL, an agent could miss a change that was saved at the same moment as another one, for example in parallel deploys. The agent confirmed the changes it had read, and Controller also cleared the one that the agent had not seen. Controller now clears only the changes that the agent has read.
- **NATS access after many deletions with MySQL and MariaDB** — with v3.9.7-rc.1, new NATS accounts no longer reached the NATS servers after about 60 application deletions or NATS switch-offs within 30 days. Applications then got `Authorization Violation`, while the API reported success. The resolver bundle with the delete claims had outgrown its database column, which holds 64 KB. Schema version 3.9.7.1 removes this limit for the content of config maps and secrets, the NATS account JWT and the microservice `config`. The last two could reach it too, for example the router configuration with several hundred services. An installation that is already stuck recovers by itself after the upgrade, within about 15 minutes.
- **Seven or more agents with a NATS server** — with MySQL, MariaDB and PostgreSQL, Controller could not set up the seventh agent with a NATS server, and its status stayed `Failed`. The list of the other agents did not fit into a database column. The same could happen when a change of the upstream NATS servers affected six or more leaf agents. Controller now shortens the list. An agent that is stuck this way recovers by itself after the upgrade, within about 15 minutes.
- **Microservices named in `extraHosts`** — with SQLite, moving a microservice that another one names in `extraHosts` to another agent failed with a timeout, and so did a changed host of an agent that is named there. Controller now saves the new address, and recreates the microservices that use it. A microservice on the same agent also keeps its container name as the address; an update of the agent used to replace it with the host of the agent.
- **Agent upgrade to a named version** — `POST /api/v3/iofog/{uuid}/version/upgrade` with `semver`, for example from `potctl upgrade agent --semver`, works for every version other than the installed one, also for an older one or a release candidate. It used to fail with "Latest is already installed" when the agent had no newer release to upgrade to.
- **Log size and role in a microservice update** — an update without `logSize` or `serviceAccount` keeps the current log size and service account role. It used to set the log size to 1 and the role to `microservice`. An update from YAML or from a template still describes the whole microservice, so one without a role sets the default role. An update from YAML or from a template without a log size keeps the current one.
- **Unknown agent in a microservice update** — an update that names an agent that does not exist fails with status 400 and changes nothing. Controller used to ignore the name and apply the rest. An application update that lists such a microservice fails too. An update from a template now also uses `agentName`; it used to keep the microservice on its agent.
- **NATS accounts after a ControlPlane is created again** — `GET /api/v3/nats/bootstrap` also returns `jwtBundle`, the full data of the `iofog-nats-jwt-bundle` ConfigMap, so the operator can create it with every account. It used to start with only the system account. When the Controller kept its database, application clients then got `Authorization Violation`, and NATS did not load their streams. Controller now also compares the ConfigMap with the database once a minute and writes missing accounts. Use an operator that reads `jwtBundle`, because NATS needs the accounts when it starts.
- **ConfigMap update** — `PATCH /api/v3/configmaps/{name}` with only `data` works and keeps the current `immutable` value. It failed with status 500 and changed nothing. Creating or updating a ConfigMap from YAML no longer needs a `spec` section, and creating a Secret from YAML no longer needs `spec.type` next to `type`.
- **Router connected to itself** — a system agent that runs the default router and was created without `upstreamRouters` got its own router as upstream on a later reconcile. The router kept working until its next restart and then did not start (`duplicates unique attribute 'name'`). Controller now leaves the agent's own router out of its upstreams, also when an update names it in `upstreamRouters`. When Controller deletes an agent, it no longer connects the default router to itself. After the upgrade, Controller finds existing connections of this kind and removes them, without a change to the agent.
- **Router, debug and NATS images during a rollout** — a Controller that started with other images and was then rolled back left its images in the catalog, and agents could pull them. Now only the longest-running Controller on a database writes the images. It checks them at every heartbeat (30 seconds by default) and corrects them. When an image changes, Controller also rebuilds the microservices that use it, so an agent that got a wrong image gets the right one. After an upgrade with new images, the router and NATS containers therefore restart soon after the old Controller has stopped, or up to two minutes later if it was an earlier release. Before, each agent took the new images with its next change. An earlier release writes its images only when it starts, so after a downgrade, restart Controller once.
- **NATS leaf credentials** — Controller now revokes a leaf user when its agent stops bridging the user's application account: the application leaves the agent, the leaf loses its upstream, the agent becomes a NATS server, its NATS instance is removed, or the agent is deleted. The user's public key goes into the account JWT's revocations, and Controller deletes the user and its creds secret. Before, these users stayed valid. The servers get the updated account JWT on the next NATS reconcile.
- **Kubernetes NATS hub bundle** — Controller now replaces the whole data map of the `iofog-nats-jwt-bundle` ConfigMap. It used one JSON patch `replace` operation per key, which the API server rejects for a key the ConfigMap does not have yet, so new application accounts did not reach the hub, and keys of deleted accounts were never removed.
- **Certificate renewal** — `POST /api/v3/certificates/{name}/renew` keeps the volume mount of the certificate and its links to agents, and tells those agents to fetch the new content. It used to delete the mount, so the agent lost the files and NATS or the router kept the old certificate. The renewed certificate also keeps its link to the CA, and its record shows the real expiry date and serial number. A certificate that lost its CA link in one earlier renewal gets it back when you renew it again. One that was renewed twice before is self-signed and stays self-signed. The renewal is refused when the CA that signed the certificate is not registered in Controller, and for a CA itself: it used to replace the CA with a certificate that can't sign others.
- **NATS cluster routes** — a NATS server on an agent now tells the other servers its own address, the agent's host and cluster port. Behind a load balancer, the hub pods used to record the address of the load balancer, dial it without end and log a TLS error each time. Running servers reload the setting without a restart. Dial attempts that are already running stop only when the hub pods restart. If a hub still logs route TLS errors after the agents have the new configuration, restart it once with `kubectl rollout restart statefulset/nats`.
- **NATS health check** — the health check of the NATS microservice calls `/healthz?js-enabled-only=true`, as the Kubernetes probes do. The full check reported a working server as unhealthy when it restarted within an hour after an application with streams was deleted. The new check no longer reports problems with single streams, consumers or the JetStream leader. The change itself does not recreate NATS containers. Where Docker or Podman runs the check, it applies from the next time the container is created.
- **Container image build** — the `Dockerfile` installs `shadow-utils` with `-y`. Without it, the build waited for a confirmation and never finished.
- **Configuration docs** — `docs/controller-config.md` and the `config.yaml` comments now show the real defaults: `vault.basePath` is `iofog/$namespace/secrets` and `otel.serviceName` is `iofog-controller`. They said `pot/$namespace/secrets` and `pot-controller`. The external OIDC examples use the client ID `controller`, the value the Controller falls back to. Behaviour is unchanged.
- **New installation on MySQL 8** — Controller creates its database on MySQL 8 with the default `sql_mode`. Before, it stopped with `Initialization failed` and `BLOB, TEXT, GEOMETRY or JSON column 'image_pull_status' can't have a default value`. Upgrades from versions before v3.9.4 stopped in the same way, for some versions with the column `description`. After the upgrade, a start that stopped with this error continues where it stopped. MariaDB was not affected.
- **Login to MySQL without TLS** — with v3.9.7-rc.5, Controller could not log in to MySQL 8 after a restart of the MySQL server when the connection has no TLS and the user has `caching_sha2_password`, the default login method. Requests got status 500, and a new Controller stopped with `Initialization failed`. `mysql2` no longer accepts the RSA key of the server without TLS unless this is allowed. Controller allows it again, as in v3.9.6, and writes a warning at the start when the connection has no TLS. Set `database.mysql.allowPublicKeyRetrieval` (`DB_ALLOW_PUBLIC_KEY_RETRIEVAL`) to `false` to refuse it. Use TLS with the CA of the server where others can reach the network path.
- **GPS settings of an agent** — creating and updating an agent now saves `gpsScanFrequency`, and `gpsDevice` in every mode. Controller used to ignore them without an error. `gpsMode: dynamic` works without `gpsDevice`; the agent then uses its own setting. `gpsMode: auto` works when the request also has coordinates, as in an exported YAML, so an agent can go back from `manual` to `auto`. An unknown `gpsMode` fails with status 400; Controller used to ignore it, or to set `manual`. **Check the GPS settings in your YAML files:** values that had no effect before now reach the agent with the next update. As before, an agent that is provisioned for the first time reports its own settings, which replace those on Controller.
- **Position of an agent after a deploy** — in `auto` and `dynamic` mode, an update no longer replaces the position that the agent reported with the coordinates in the request, which can be old.
- **Coordinates with MySQL and MariaDB** — Controller now stores the coordinates of an agent in full. They were cut to about six digits, which moved a position by up to 55 meters. The path in `gpsDevice` can now be longer than 36 characters with MySQL, MariaDB and PostgreSQL, for example `/dev/serial/by-id/...`. Before, Controller refused every settings report of such an agent. Schema version 3.9.7.4 changes the columns.

## [v3.9.6]

### Added

- **SBOM** — `make sbom` writes `SBOM.md`, `LICENSE-3RD-PARTY.md`, `sbom.cdx.json` (CycloneDX 1.6) and `sbom.spdx.json` (SPDX 2.3) from `sbom.json` with license-gen v1.0.0. They cover the npm packages in `package-lock.json`, the SQLite library bundled in `sqlite3`, and the embedded EdgeOps Console release. CI runs `make sbom-check`, which fails when the files are stale.

### Fixed

- **WebSocket settings** — the docs and the `config.yaml` comments now say which `server.webSocket` keys have no effect: `perMessageDeflate`, `allowExtensions`, `pongTimeout`, `handshakeTimeout`, `maxPayload` (use `security.maxPayload`), `maxFrameSize`, `session.timeout`, `session.maxConnections`, `session.replicaMaxConcurrentWs` and `ha.crossReplicaRequiresAmqp`. Behaviour is unchanged.
- **Node provisioning** — `POST /api/v3/agent/provision` accepts architecture types 3 (riscv64) and 4 (arm). The schema allowed only 0 to 2, so riscv64 and arm Edgelet nodes failed to provision with a validation error. The API reference already listed 0 to 4.
- **Container image dependencies** — the image installs the Controller's production dependencies from `package-lock.json` with `npm ci --omit=dev`, so it gets the same versions and `overrides` as CI and the audit. Before, `npm i -g` of the packed module resolved dependencies afresh and ignored both. The install path, the `iofog-controller` command and the start command are unchanged.

### Changed

- Embedded **EdgeOps Console** default **v1.1.4 → v1.2.0**
- **`ws` ^8.21.0 → ^8.23.3** — address GHSA-37g9-w4hg-h9qr.
- **`node-forge` ^1.4.3 → ^1.4.5** — address GHSA-w73w-hhm4-q25p.
- **`tar` override ^7.5.19 → ^8.0.2**, with a **`node-gyp` ^13.2.0** override in place of the `node-gyp` → `undici` override — address GHSA-343g-5v7x-x325, GHSA-3wwj-8j6r-q339, GHSA-4pf9-5fpx-xmr6, GHSA-5qxq-cgm8-6j7r, GHSA-7c32-79xj-j3jp, GHSA-9239-v992-p74f, GHSA-9hmx-4f52-v64x, GHSA-ffhw-4r4q-5cwv, GHSA-gvrf-jx37-rjv5, GHSA-hqgx-p3r3-2cfg, GHSA-jmj2-9c5q-vw73, GHSA-mhqm-9wj8-w7r4, GHSA-mpg7-vg3p-wc3m, GHSA-p96f-8xj2-g85p, GHSA-ph3c-p786-j4rp, GHSA-qv2w-fc3h-pm27, GHSA-rgjp-p5j7-w36x, GHSA-wpwg-r92p-fjjh and GHSA-xm6h-2993-3ch9. `sqlite3` 6.0.1 declares `tar` ^7.5.10 and an optional `node-gyp` 12.x peer; it uses `tar` only to unpack its bundled SQLite source during a source build. The `sqlite3` source build passes with `tar` 8.1.9 and `node-gyp` 13.2.0.
- **`protobufjs` override ^7.6.5 → ^7.6.6** — address GHSA-vr58-973w-rrxh and GHSA-85hq-9rm8-3w8q (transitive via `@google-cloud/secret-manager`).
- **Lockfile refresh** — `cross-spawn` 6.0.6 → 6.0.10 (GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f) and `semver` 5.7.2 → 5.7.3 and 7.8.4 → 7.8.6 (GHSA-rfgr-cjwv-66j6). `better-npm-audit audit -p` is clean. Dev-only `glob`, `minimatch` and `semver` 7.5.2 (through `snyk`) remain flagged.
- Dockerfile base image digest pins refreshed for **`node:24-bookworm`** (console-builder and builder) and **`ubi9/nodejs-24-minimal`**.

## [v3.9.5]

### Added

- **NATS topology `jsDomain`** — each NATS node on `/api/v3/network-topology/nats/nodes`, the NATS overview, the subgraph, and node detail includes `jsDomain`. A hub or server reports the Controller namespace. A leaf reports the agent name, or `null` when the agent row is missing.

### Fixed

- **NATS operator rotation on Kubernetes** — resolver reconciliation writes the new operator JWT into `iofog-nats-config` when that line differs. The NATS image reloads `server.conf`. The `nats` StatefulSet is not rolled for this change.
- **Embedded OIDC token call** — the Controller's own authorization-code exchange dials `127.0.0.1` on the API port instead of the public issuer. The browser still uses the public HTTPS URL. When the listener is HTTPS, the loopback connection pins the listener certificate. When the listener is HTTP, including dev mode with TLS files set, the dial is plain HTTP. External issuers are unchanged.
- **WebSocket per-address limits behind a proxy** — the connection cap and the handshake cap use the same hop count as `TRUST_PROXY`. `true` is one hop, the address the closest proxy appended. A hop count, including `"2"`, trusts that many hops. With trust-proxy off, `X-Forwarded-For` is ignored. Closing the socket frees that same address.

### Changed

- **Service `defaultBridge`** — a `microservice` or `agent` service accepts the agent name or the agent uuid of an interior that agent's router can reach. Uuid is matched first, then the agent name. The stored value is that agent's uuid. `default-router` stays the literal hub id. Reachability walks the interior mesh in both directions, so a bridge behind another interior is accepted and a bridge in another island is rejected. On Kubernetes, `k8sType`, `servicePort`, and the cluster Service are used only for `default-router`. A named bridge stores the listener on that router and sets `serviceEndpoint` to its host.
- **NATS leaf solicit list** — a leaf keeps one remote per application account. Every named upstream is a URL on that remote, dialed one at a time. Naming several servers in the same cluster no longer opens a connection per server.
- **Leaf upstreams** — omitted on create attaches to `default-nats-hub` only. `[]` attaches to nothing. A later update that omits the field still keeps the stored list. A list is either servers or leaves. A mix, a cycle, or two leaf parents that do not share the same next hop is rejected. A leaf may attach to a leaf that itself has no upstream.
- **Leaf listener** — a leaf listens for child leaves on the leafnode port, with TLS and advertise set to the agent host. A changed leaf broker config is written to the ConfigMap. The leaf container is not rebuilt.
- **Server cluster** — `upstreamNatsServers` on a server is not used and is not stored. Every server is connected to every other server, and cluster routes are that mesh. On Kubernetes, `iofog-nats-config` is patched when that route list changes, including a server that becomes a leaf. The `nats` StatefulSet rolls when the list gains its first route or loses a route. Adding a route to a cluster that already has routes does not roll it.
- **Parent leaf accounts** — a leaf's resolver, upward remotes, and leaf credentials include the application accounts of the leaves below it. Changing a leaf's upstream list refreshes every leaf above the parents that were added or removed. Turning an application's NATS access on or off, deleting the application, or creating, deleting, or moving one of its microservices, refreshes that agent, every leaf above it, and the servers.
- **`@google-cloud/secret-manager` ^6.1.1 → ^7.2.0** — drop production `glob` 10.5.0 and nested `minimatch` 9.0.9 pulled in through `google-gax` 5 and `rimraf` 5 (GHSA-3g3m-2fjr-6pw4, GHSA-g3hv-75wg-m249). Secret Manager client calls are unchanged. The same advisories remain on dev-only `mocha`, `nyc`, and `sequelize-cli`. `better-npm-audit audit -p` is clean.
- Dockerfile base image digest pins refreshed for **`node:24-bookworm`** (console-builder and builder) and **`ubi9/nodejs-24-minimal`**.
- Embedded **EdgeOps Console** default **v1.1.3 → v1.1.4**
- **`node-forge` ^1.4.2 → ^1.4.3**.

### Unchanged

- JetStream domains stay the Controller namespace on a server and the agent name on a leaf.

## [v3.9.4]

### Added

- **Microservice `imagePullStatus`** — `failed` when the desired image is not on the device. The agent omits the key otherwise, including a healthy run and a pull still in progress. GET microservice `status` always includes the field and returns `""` when there is no outstanding pull failure. Observed `status` stays `RUNNING` or `QUEUED`. `errorMessage` keeps the pull text until the pull succeeds. `lastError` is unchanged and can remain after success.
- **`MicroserviceStatuses.image_pull_status`** on the 3.9.4 baseline and on the 3.9.4 upgrade (sqlite, mysql, postgres).

### Fixed

- **Fog node logs** — a log session is allowed while `daemonStatus` is `RUNNING` or `WARNING`. `WARNING` means the agent is still reporting and the platform has an issue. Other daemon statuses still fail with `Fog is not running`.

### Changed

- Embedded **EdgeOps Console** default **v1.1.2 → v1.1.3**
- Dockerfile runtime base image digest pin refreshed for **`ubi9/nodejs-24-minimal`**.
- **`node-forge` ^1.4.0 → ^1.4.2** — address CVE-2026-85393 (GHSA-86w9-cpqp-85rv, PKCS#1 v1.5 signature verification) and the PEM and ASN.1 denial-of-service fixes in 1.4.1. Certificate generation and PEM parsing are unchanged.
- **`qs` 6.16.0 → 6.16.1**, including the `qs` override — address GHSA-6pq8-jhm2-2vcw (`stringify` with `arrayFormat: 'comma'` throws on a non-callable `toString`).
- **Audit exception removed** — `.nsprc` no longer ignores advisory **1240912**. `node-forge` 1.4.2 patches CVE-2026-85393.

## [v3.9.3]

Microservice `supplementalGroups` for Edgelet v1.1.3. A non-root process can join extra host group IDs, such as the group that owns a device node, without running privileged.

### Added

- **`supplementalGroups`** — array of numeric host group IDs on a microservice. At most 16 unique whole numbers from 0 through 4294967295. Omit, null, or `[]` means no extra groups. Duplicates, names, and non-integers are **400**. The list is stored sorted ascending.
- **`Microservices.supplemental_groups`** on the 3.9.3 baseline and on the 3.9.3 upgrade (sqlite, mysql, postgres).

### Changed

- **Agent microservice list** includes flat `supplementalGroups` on every item (`[]` when there are none). A change to the list sets `rebuild` and the existing `microserviceList` flag. No new route and no new `getChanges` flag.
- Dockerfile runtime base image digest pin refreshed for **`ubi9/nodejs-24-minimal`**.
- Embedded **EdgeOps Console** default **v1.1.1 → v1.1.2**

### Fixed

- **Embedded auth user delete** removes the account so the same email can be created again. A user row left by an earlier soft delete is removed when that email is claimed.

## [v3.9.2] - 2026-10-20

Patch release. No schema or API change. Upgrade from v3.9.1 is a Controller and image replace. The two fixes below apply to every release from v3.8.0 through v3.9.1.

### Added

- **External OIDC issuer CA** — `OIDC_ISSUER_TLS_PATH_CA` (`auth.issuer.tls.path.ca`) or `OIDC_ISSUER_TLS_BASE64_CA` (`auth.issuer.tls.base64.ca`) trusts an HTTPS issuer signed by a private CA. Path wins when both are set. The CA is added to the Mozilla roots for discovery, the token call, and JWKS only. Certificate checks stay on. Embedded mode ignores these keys.

### Changed

- Dockerfile base image digest pins refreshed for **`node:24-bookworm`** (console-builder and builder) and **`ubi9/nodejs-24-minimal`**.

### Fixed

- **Operator WebSocket access tokens** — user exec and log upgrades verify the access token (signature, issuer, audience, and expiry) before RBAC. An unsigned token, an expired token, a refresh token, or a token for another issuer or audience is rejected. Agent exec and log sockets still use the fog token. (CWE-347)
- **Template rendering** — Liquid substitution on `POST`, `PUT`, and `PATCH` runs only after RBAC. The engine refuses template file reads, and it rejects a `range` wider than 10,000 or a render that passes 100,000 `for` iterations. (CWE-400)

## [v3.9.1] - 2026-10-13

Patch release. No schema or API change. Upgrade from v3.9.0 is a Controller and image replace.

### Added

- **Operator docs** — configuration and environment overrides (`docs/controller-config.md`), NATS account and user provisioning (`docs/nats-access.md`), `NatsAccountRule` and `NatsUserRule` fields (`docs/nats-rules.md`), router `kind: Service` (`docs/service-interconnection.md`), and the three networking topology guides for the control plane, messaging fabric, and service interconnection.
- **RBAC reference** — system-role table now lists verbs per resource, including `networkTopology`. Documents the password-change gate (`protect()` only; `/api/v3/user/*` handlers do not call it) and the Edgelet local API roles `agent-admin` and `microservice`.

### Changed

- **`express` 4.22.2 → 4.22.3**, with an `express` → **`proxy-addr` 2.0.8** override — address GHSA-jqcg-44mw-7w3h (IPv4-mapped IPv6 trust-subnet spoofing).
- **Audit exception** — `.nsprc` ignores advisory **1240912** (`node-forge` <= 1.4.0, GHSA-86w9-cpqp-85rv / CVE-2026-85393) until **2027-01-12**. No patched release exists. Controller generates and signs certificates and parses PEM fields; it does not verify untrusted PKCS#1 signatures with `node-forge`.
- **`snyk` ^1.1291.0 → ^1.1308.0** (devDependency).
- Embedded **EdgeOps Console** default **v1.1.0 → v1.1.1** in the Dockerfile, Makefile, CI build env, `.env.example`, and `scripts/build-console-dev.js`.
- Dockerfile base image digest pins refreshed for **`node:24-bookworm`** (console-builder and builder) and **`ubi9/nodejs-24-minimal`**.
- OpenAPI tag **Microservice Templates** now has a description.

### Fixed

- **Agent status on hardware-signature change** — `securityViolationInfo` is now `Quarantined: HW signature mismatch` (34 characters). The previous text exceeded `Fogs.security_violation_info VARCHAR(36)`, so `PUT /api/v3/agent/status` returned 500 when `warningMessage` contained `HW signature changed` or `HW signature mismatch`.

## [v3.9.0] - 2026-09-26

Controller **v3.9.0** (GA). **Upgrade from v3.8.0** is supported. Feature and schema history is in the **v3.9.0-rc.*** sections below.

### Fixed

- **Fog host certificates** — fog platform reconcile creates or replaces router and NATS certificates when the stored host list omits the operator host, or when router or NATS mode crosses `none`. The new certificate lists the operator host and the static local and bridge names. Fog IP addresses are not copied, so a previous host address still on the fog row is not kept. Switching `edge`/`interior` or `leaf`/`server` leaves certificates in place when the operator host is already listed. Replacing a certificate updates the TLS secret in place and increments the linked volume mount version. **`volumeMounts`** is set when a certificate secret is written.
- **System NATS catalog item** — corrected the system catalog name **`NATs` → `NATS`** in `NATS_CATALOG_NAME`, `getNatsCatalogItem`, and NATS provisioning errors. **3.9.0 baseline** seed data uses `NATS`. **3.8→3.9 upgrade** applies an idempotent **`UPDATE` in the v3.9.0 seeder** (sqlite, mysql, postgres) so upgraded databases match code and startup system-image configuration. Existing NATS microservices keep the same `catalog_item_id`.

### Changed

- Embedded **EdgeOps Console** default version **v1.1.0-rc.6** → **v1.1.0** (GA) in Dockerfile, Makefile, CI build env, `.env.example`, and `scripts/build-console-dev.js`.
- Dockerfile runtime base image digest pin refreshed for **`ubi9/nodejs-24-minimal`**.
- **`moment` 2.30.1 → 2.31.0** — address GHSA-4p3w-j4w9-5jqw (path traversal via crafted locale name).
- **`multer` 2.3.0 → 2.4.0** — address GHSA-3pph-fpjx-jg34 (DoS via orphaned disk writes on aborted uploads).
- **`undici` ^7.29.0 → ^7.30.0** (direct) — address runtime HTTP/WebSocket client advisories (OIDC custom fetch).
- **`brace-expansion` 5.0.9 → 5.0.12** override — address GHSA-q2hr-2g5m-vwhr, GHSA-qhr7-859c-m2p7, GHSA-6j4f-fj2g-mc7p (minimatch transitive DoS).
- **`ip-address` ^10.3.1 → ^10.7.2** override — address SSRF/trust-boundary advisories in the Kubernetes client SOCKS chain (GHSA-rpw4-54j3-4h4q, GHSA-2vr4-cq9g-pvrc, GHSA-j6r3-76f7-8jcv, GHSA-h3mg-xc3c-68pw).
- **`node-gyp` → `undici` ^6.28.0 → ^6.29.0** override — address build-time `undici` advisories pulled by **`sqlite3`** native install.
- **`@grpc/grpc-js` 1.14.4 → 1.14.5** override — address GHSA-m9gg-hp2v-232j and GHSA-f596-whhp-79r4 (transitive via `@google-cloud/secret-manager` / OpenTelemetry SDK).

## [v3.9.0-rc.9]

### Added

- **Fog status (host capacity + OS)** — agent `PUT /api/v3/agent/status` accepts and persists `systemCpus`, `systemTotalMemory`, `systemAvailableMemory`, `systemTotalDisk`, `systemAvailableDisk`, `systemOs`, `systemOsVersion`, and `systemKernelVersion`. User `GET /api/v3/iofog` and list return the stored values. `systemTotalCpu` remains host CPU busy **0–100%**; `diskUsage` remains Edgelet data-directory usage in **GiB**, not host filesystem totals. Columns on 3.9.0 baseline and 3.8→3.9 upgrade (sqlite, mysql, postgres). Omitted keys leave prior values unchanged.

### Changed
- Embedded **EdgeOps Console** default version **v1.1.0-rc.5** → **v1.1.0-rc.6**

## [v3.9.0-rc.8]

### Changed
- Embedded **EdgeOps Console** default version **v1.1.0-rc.4** → **v1.1.0-rc.5**

## [v3.9.0-rc.7]

### Changed

- **Fog status** — user GET and list return `knowledgeStatus` as the stored JSON string, matching `modelStatus`. Callers parse it.
- Dockerfile runtime base image digest pin refreshed for **`ubi9/nodejs-24-minimal`**.

## [v3.9.0-rc.6]

Fleet Knowledge artifacts: curated documents, datasets, and vector indexes distributed like Models, with a separate name namespace and Hub dataset pulls.

### Added

- **Fleet Knowledge API** — `GET/POST/PATCH/DELETE /api/v3/knowledge`, YAML create/upsert (`kind: Knowledge`), and volumeMount-style `GET/POST/DELETE …/knowledge/:name/link`; server-generated uuid; agent `GET /api/v3/agent/knowledge` returns linked rows only (`{ "knowledge": [ … ] }`).
- **`PATCH /api/v3/microservices/:uuid/knowledge`** — user microservices only; `microserviceKnowledge` change flag and rebuild rules for bind path / permissions / empty↔non-empty catalog transitions.
- **Fog status** — `knowledgeStatus` (JSON string), `activeKnowledge` (managed count), `knowledgeLastUpdate` (Unix ms).
- **v3.9.0 schema** — `Knowledge`, `FogKnowledge`, catalog tables, change-tracking flags, fog status columns on baseline and 3.8→3.9 upgrade.

### Changed

- **`modelLastUpdate`** — documented as Unix milliseconds (same clock as `knowledgeLastUpdate`).
- **MS catalog validation** — `knowledge.bindPath` must not collide with volumes, tmpfs, or the models catalog path. A non-empty `bindPath` on a models or knowledge catalog requires at least one item.
- **RBAC + swagger** — resource `knowledge`; viewer get/list; SRE/developer/admin full + link.
- Dockerfile base image digest pins refreshed for **`node:24-bookworm`** (console-builder and builder stages)
- Embedded **EdgeOps Console** default version **v1.1.0-rc.3** → **v1.1.0-rc.4**

### Notes

- Knowledge names are a separate namespace from Models. HF Knowledge uses the Hub dataset API; there is no `repoType` field.
- `format` is a soft hint. Known values persist; anything else stores `unknown`. Unknown format is not a 400.
- `getChanges.prune` still does not delete volumes. Unused **local** Knowledge prune is agent-side on the same flag. `system prune` does not drop Knowledge trees.

## [v3.9.0-rc.5]

Additive microservice `VOLUME` mapping `scope` for Edgelet private vs node-global shared claims. Reclaim stays on-node (`edgelet volume`); no new Controller prune flag.

### Added

- **`volumeMappings[].scope`** — `private` (default) or `shared`. Meaningful only when `type` is `volume`. Omit, null, or empty → `private`. Unknown values on `type: volume` are **400**. Other mapping types always store `private`.
- **`VolumeMappings.scope`** column on 3.9.0 baseline and 3.8→3.9 upgrade (sqlite, mysql, postgres).

### Changed

- **Agent microservice list** includes `scope` on each volume mapping (lowercase).
- **Volume-mapping create/delete** sets microservice `rebuild` and `microserviceCommon` so the agent applies the change.
- **`type: volume` `hostDestination`** charset matches Edgelet: `[a-zA-Z0-9][a-zA-Z0-9_.-]*`.
- Embedded **EdgeOps Console** default version **v1.1.0-rc.2** → **v1.1.0-rc.3**

### Notes

- Shared names are node-global. Controller does not unique-check names or `runAsUser` across consumers (local workloads exist). Use distinct names (`nodered-config`).
- Controller and system microservices always persist `private`. Explicit `scope: shared` on those workloads is **400**.
- `deleteWithCleanup` remains unused; operators reclaim with `edgelet volume` / `deprovision --purge-volumes`.
- Switching private → shared does not copy existing UUID directories. Older agents ignore `scope` (every `VOLUME` stays per-UUID) with no merge after upgrade.

## [v3.9.0-rc.3]

Observed microservice status and fog liveness: live CPU/memory only while a microservice is RUNNING, and node quietness judged by when Controller last received a status PUT.

### Fixed

- **Stopped/inactive microservices** no longer keep the last CPU/memory sample after stop, deactivate, or a non-RUNNING agent report.
- **Fog liveness** uses Controller receipt time (`lastStatusTime`), not the agent's clock, so clock skew no longer flaps nodes UNKNOWN.
- **Status jobs** walk the fleet in small transactions and no longer delete microservices from the liveness cleaner.

### Added

- **Microservice last-crash columns** — `last_error`, `last_error_at`, `restart_count` on `MicroserviceStatuses` (baseline 3.9.0 and 3.8→3.9 upgrade).

### Changed

- **GET microservice meters** — `status.cpuUsage` and `status.memoryUsage` are 0 unless observed `status` is `RUNNING`.
- **Operator stop / application deactivate** — GET shows `STOPPING` and zero meters immediately, before the next agent PUT.
- **Microservice last crash** — GET `status` always includes `lastError`, `lastErrorAt`, and `restartCount`. `errorMessage` is the current failure (cleared by the agent after 30s RUNNING); last crash is kept after recovery.
- Embedded **EdgeOps Console** default version **v1.1.0-rc.1** → **v1.1.0-rc.2**

## [v3.9.0-rc.2]

### Fixed

- **`PATCH /api/v3/iofog/{uuid}` after Controller upgrade** — stale `bluetoothEnabled` / `abstractedHardwareEnabled` keys in `"FogPlatformSpecs".spec_json` (written before HAL removal) caused validation failure with misleading `Invalid fog platform spec field 'instance'`. Platform spec merge and upsert now whitelist allowed fields only; validation errors name the rejected field.
- **`POST /api/v3/runtimeClasses/{name}/link`** — refused link when the RuntimeClass name is not in the target fog `availableRuntimes` (same rule as microservice deploy runtime validation).


## [v3.9.0-rc.1]

Fleet models, RuntimeClass, registry extensions, microservice catalog PATCH, MicroserviceTemplate, and HAL/BLE removal for Edgelet v1.1+ handoff. Targets **v3.9.0** schema (user tags).

### Added

- **Fleet models API** — `GET/POST/PATCH/DELETE /api/v3/models`, YAML create/upsert, and volumeMount-style `GET/POST/DELETE …/models/:name/link`; server-generated uuid; agent `GET /api/v3/agent/models` returns linked rows only.
- **RuntimeClass API** — `GET/POST/PATCH/DELETE /api/v3/runtimeClasses`, YAML, link endpoints (edgelet fogs only), and agent `GET /api/v3/agent/runtimeClasses`.
- **Registry `type` / `ca` / `insecure`** — Hub system registry by Hugging Face url+`hf`; MS and catalog image pulls remain **oci-only**.
- **`PATCH /api/v3/microservices/:uuid/models`** — `microserviceModels` change flag and rebuild rules for bind path / permissions / empty↔non-empty catalog transitions.
- **Microservice container fields** — commands/cmd alias, CDI devices, capabilities, health check, and related agent wire fields.
- **MicroserviceTemplate** — CRUD + YAML; deploy overlay via `POST /microservices` + `template`.
- **Agent status ingest** — `modelStatus`, `activeModels`, `modelLastUpdate`, `runtimeClasses`, `availableCdiDevices`, `podId`; getChanges flags `models`, `runtimeClasses`, `microserviceModels`.
- **v3.9.0 schema** — `Models`, `RuntimeClasses`, link tables, registry columns, template tables. Fresh install uses baseline 3.9.0 migrate+seed; upgrade from 3.8.0 applies incremental 3.9.0 only.

### Changed

- **MS deploy** — auto-links referenced fleet models and RuntimeClass on edgelet agents; validates runtime against `availableRuntimes`.
- **RBAC + swagger** — models, runtimeClasses, microserviceTemplates, and agent model/runtime routes documented and catalogued.
- Embedded **EdgeOps Console** default version **v1.0.13** → **v1.1.0-rc.1**

### Removed

- **HAL/BLE provisioning** — user HAL/USB routes, RESTBlue/HAL system catalog items, fog `bluetooth`/`hal` flags, and `deviceScanFrequency` from agent config wire (Edge Guard retained).
- **Agent HAL routes** — hardware inventory PUT/GET paths under `/api/v3/agent/hal/*`.


## [v3.8.3-rc.3] - September 2026

Additional security dependency patches and dev tooling refresh.

### Changed

- **`mysql2` 3.10.1 → 3.23.1** — address GHSA-3f6p-5ww8-9rcr (auth-plugin downgrade / cleartext credential leak) and GHSA-rgwj-5xj2-c3m3 (compressed-protocol decompression DoS).
- **`qs` 6.15.2 → 6.16.0** (direct + override) — address GHSA-x5fp-wj9c-mxmx and GHSA-4mjr-xmp4-gh2g for Express/body-parser transitive copies.
- **`nyc` 15.1.0 → 18.0.0** — refresh dev coverage tooling (Istanbul 6 / updated Babel stack); pulls **`browserslist` 4.28.8**, clearing GHSA-c83g-rgw3-j3cx and GHSA-73wf-gq98-2v4g from the coverage toolchain.
- Dockerfile base image digest pins refreshed for **`node:24-bookworm`** (console-builder and builder stages) and **`ubi9/nodejs-24-minimal`**.

### Fixed

- Production **`better-npm-audit`** CI gate — **`mysql2`** and **`qs`** advisories resolved; **`browserslist`** cleared via **`nyc`** upgrade (dev-only).


## [v3.8.3-rc.2] - August 2026

Docker image digest pin refresh for reproducible multi-arch builds.

### Changed

- Dockerfile base image digest pins refreshed for **`node:24-bookworm`** (console-builder and builder stages) and **`ubi9/nodejs-24-minimal`**.


## [v3.8.3-rc.1] - August 2026
Security patch release: resolve npm audit findings across transitive and direct dependencies. No API or operator-facing behavior changes intended.
### Changed
- **`js-yaml` 4.3.0 → 4.3.1** — address GHSA-5p4m-2wfm-xmqj (quadratic CPU consumption in `!!omap` resolution).
- **`oidc-provider` ^9.8.4 → ^9.11.3** — pulls in upstream dependency cleanup (removes vulnerable transitive `nanoid`; GHSA-28wg-ghj8-5hjv) and adapter/logout fixes within the 9.x line.
- **`undici` ^7.29.0** (direct) and **`node-gyp` → `undici` ^6.28.0** override — address HTTP client advisories in runtime and native-module build tooling.
- **`ip-address` ^10.3.1** override — address SSRF/trust-boundary advisories in the Kubernetes client SOCKS dependency chain.
- **`brace-expansion` 5.0.9** override refresh.
- Dockerfile **`ubi9/nodejs-24-minimal`** base image digest pin refreshed.
- Embedded **EdgeOps Console** default version **v1.0.12** → **v1.0.13**
### Fixed
- Production **`better-npm-audit`** CI gate passes with zero outstanding advisories.

## [v3.8.2] - 2026-08-06

Plan 21: liveness/readiness probe split and structured agent auth errors (coordinate with Edgelet v3.8.2). Also embedded OAuth logout/re-login hardening, EdgeOps Console **v1.0.12**, operator sizing docs, **SQLite write-queue self-recovery** for long-running single-node deployments, and **`NATS_SERVER_URL`** for NATS-enabled application microservices.

### Added

- **`GET /api/v3/live`** — public **liveness** probe (process up; always 200 while HTTP server listens).
- Structured agent fog JWT errors on **`/api/v3/agent/*`**: **`code`** + **`retryable`** on 401 (credential failure) and 503 (Controller dependency failure).
- **`docs/operations/sizing.md`** — hardware sizing guide by fog count (Kubernetes and Remote ControlPlane).
- **SQLite transaction recovery settings** — `settings.dbWriteQueueBackpressureDepth` (default **32**), `settings.dbTransactionTimeoutReadinessMs` (**5000**), `settings.dbTransactionTimeoutInteractiveMs` (**15000**), `settings.dbTransactionTimeoutBackgroundMs` (**120000**); env overrides **`DB_WRITE_QUEUE_BACKPRESSURE_DEPTH`**, **`DB_TRANSACTION_TIMEOUT_*_MS`** (see `docs/operations/database-transactions.md`).
- **OTEL DB metrics** — `db.transaction.timeouts` and `db.write_queue.background_shed` for queue surgery and stuck-transaction visibility.
- **Microservice NATS connection URL** — when `natsConfig.natsAccess` is enabled, Controller injects **`NATS_SERVER_URL`** alongside **`NATS_CREDS_PATH`** into the microservice env (delivered on `GET /api/v3/agent/microservices`). Resolution: fog with local NATS + bridge mode → `nats://nats.default.svc.bridge.local:{serverPort}`; fog with local NATS + `hostNetworkMode` → `nats://localhost:{serverPort}`; fog without local NATS → `nats://{hub.host}:{serverPort}` (default port **4222**). Enable/update/disable follows the same lifecycle as NATS creds; missing hub when no local NATS returns **400**.
- **Agent propagation outbox** — catalog and registry microservice/fog fan-out runs in the background via **`ReconcileOutbox`** kind **`agent_propagation`** (~1 drainer tick eventual consistency). Config: **`settings.agentPropagationFogNotifyBatchSize`** (default **100**), env **`AGENT_PROPAGATION_FOG_NOTIFY_BATCH_SIZE`**.

### Changed

- **`GET /api/v3/status`** — public **readiness** probe: verifies database, vault (if enabled), and embedded auth signing material; returns **503** with **`Retry-After: 5`** when not ready (same JSON fields as before on **200**).
- **`checkFogToken`** — infrastructure failures map to **503** instead of generic **401**; credential failures return explicit agent auth codes (e.g. **`AGENT_JWT_ALREADY_USED`**).
- **`iofog-controller` daemon elevation check** uses **`/api/v3/live`** instead of **`/status`**.
- Embedded **EdgeOps Console** default version **v1.0.10** → **v1.0.12** (Dockerfile, Makefile, CI build env, `.env.example`, `build-console-dev.js`).
- Embedded OAuth BFF authorize sends **`prompt=login`** so each browser sign-in starts a fresh issuer interaction.
- **`POST /api/v3/user/logout`** (embedded) clears issuer Session/Grant/Interaction state and destroys the BFF express-session when present (refresh-token revocation unchanged).
- Dependency bumps: OpenTelemetry **0.221.x**, **`body-parser` 1.20.6**, **`js-yaml` 4.3.0**, **`undici` ^7.28.0**; Dockerfile base image digest pins refreshed.
- **SQLite write queue backpressure** — when total queued depth exceeds **`dbWriteQueueBackpressureDepth`**, new **background** enqueue is rejected (`QueueBackpressureError` → **503** when surfaced through agent auth); **`dbWriteQueueMaxDepth`** (**256**) remains alert-only.
- **SQLite transaction timeouts** — per-lane timeouts abort stuck work, recycle the sqlite pool, and allow the queue worker to continue (interactive **15s**, background **120s**).
- **`checkFogToken` transaction scope** — agent handler runs inside the auth transaction via **`runWithTransactionContext`**, so nested **`runInTransaction()`** reuses the parent writer instead of enqueueing a second sqlite transaction.
- **Readiness database probe (SQLite)** — **`SELECT 1`** for **`GET /api/v3/status`** runs outside the global write queue with a **5s** timeout, so health checks stay responsive under write-queue pressure.
- **Catalog/registry propagation** — interactive catalog image/registry updates and registry CRUD commit source-of-truth + outbox enqueue only; bulk microservice rebuild, registry-id propagation, and fog change-tracking notify run in the background drainer (chunked for large fleets).

### Fixed

- **SQLite ControlPlane freeze after multi-day uptime** — a hung sqlite transaction could block the global write queue indefinitely (queue depth > **256**, console/potctl/iofogctl and **`/api/v3/status`** unresponsive until restart). Self-recovery: transaction timeouts, pool recycle, and background queue shedding under sustained backpressure.
- **Agent auth nested-transaction deadlock (SQLite)** — **`checkFogToken`** authenticated in one transaction then invoked the handler outside ALS, allowing nested writes to deadlock the single-connection pool on hot agent routes (e.g. status/config polling).
- **Secret PATCH** — omitted **`type`** in the update body now defaults to the existing secret type instead of **400** `Secret type mismatch` (fixes JSON PATCH and YAML secret updates that send only **`data`**).
- **Embedded OAuth re-login after logout** — stale issuer session could yield **`access_denied`** on callback; logout now tears down issuer/BFF OAuth state and authorize forces fresh login.
- **OAuth callback errors** — issuer errors (e.g. **`access_denied`**) redirect to **`{consoleUrl}/login?oauthError=...`** instead of **401 JSON** on the API port.

### Edgelet / ControlPlane

- Kubernetes: **`livenessProbe`** → **`/api/v3/live`**, **`readinessProbe`** → **`/api/v3/status`**.
- Edgelet must retry **503** and must not deprovision on retryable failures. See **edgelet-invariants.md** §16.

---

## [v3.8.1] - 2026-07-11

Patch release: EdgeOps Console refresh, console caching, RBAC and upload hardening, cluster-controller list filtering, and application-template deploy cleanup.

### Added

- **`GET /api/v3/cluster/controllers`** — optional query param **`includeInactive=true`** returns historical inactive replica rows; default list excludes inactive controllers.
- **`scripts/check-dockerfile-digests.sh`** — skopeo-based check that digest-pinned Dockerfile base images match current registry manifest lists (multi-arch aware).

### Changed

- Embedded **EdgeOps Console** default version **v1.0.9** → **v1.0.10** (Dockerfile, Makefile, CI build env, `.env.example`, `build-console-dev.js`).
- **`multer`** upgraded to **2.2.0**; multipart uploads capped at **1** file, **10** fields, **`fieldNestingDepth: 0`**.
- Dockerfile base image digest pins refreshed for **`node:24-bookworm`** and **`ubi9/nodejs-24-minimal`**.
- EdgeOps Console static serving — **`Cache-Control`** policy: **`no-cache`** for `index.html` and SPA fallbacks, **`no-store`** for `controller-config.js`, **`immutable`** long cache for hashed **`assets/`**, **24h** cache for **`branding/`**.

### Fixed

- **RBAC authorization pool pressure** — fresh RBAC cache hits serve cached allow/deny decisions without opening a DB transaction; full auth path runs only on cache miss or stale version.
- **Multipart upload DoS** — multer limits mitigate unbounded field nesting / file count abuse on file-upload routes.
- **Application template deploy** — template populate excludes **`created_at`** / **`updated_at`** so deploy-from-template does not leak template metadata into the generated application payload.

---

## [v3.8.0] - 2026-07-03

Controller v3.8 is a **greenfield** release aligned with **Edgelet**. There is **no upgrade path** from v3.7: use a fresh database and redeploy Controller + Edgelet together.

### Breaking changes

#### Agent runtime

- **Edgelet only** — v3.7 legacy field agents are **not supported**.
- Requires **Edgelet v1.0.0-rc.1+** on the same release train (pin e.g. `v1.0.0-rc.1` with Controller `v3.8.0`).
- Provision accepts `containerEngine`: `edgelet` | `docker` | `podman` (was docker-implied).
- Agent config: `dockerUrl` → **`containerEngineUrl`**; `dockerPruningFrequency` → **`pruningFrequency`**.
- Agent architecture: `fogType` / `fogTypeId` → **`arch`** / **`archId`** (ids: 0=auto, 1=amd64, 2=arm64, 3=riscv64, 4=arm).
- Agent status: removed **`processedMessages`**, **`messageSpeed`**; added **`availableRuntimes`**, optional **`runtimeAgentPhase`**, **`controlPlaneQuiesced`**.
- Default container registry: **`docker.io`** (was `registry.hub.docker.com`).
- Reserved ports: **54321**, **54322**, **53**.
- New field-agent endpoint: **`POST /api/v3/agent/controller/register`** (system fogs only; Edgelet rc.1+). Register body accepts full container workload fields (`cmd`, `isPrivileged`, `healthCheck`, `capAdd`/`capDrop`, `extraHosts`, resources, etc.) with the same semantics as user microservice deploy; excludes `serviceAccount`, `natsConfig`, and ownership fields.

#### API — architectures and applications

- **`GET /api/v3/fog-types`** → **`GET /api/v3/architectures/`** (public).
- **`/api/v3/flow/*`** → **`/api/v3/application/*`**; RBAC resource **`flows`** → **`applications`**.
- Microservice create: **`application`** string (name) in body — **`flowId` query param removed**.
- Error codes: **`INVALID_FLOW_*`** → **`INVALID_APPLICATION_*`**.
- Catalog and microservice images: **`images[]`** with `{ containerImage, archId }` (up to **4** per arch 1–4); single-image-only create removed.
- Microservice **`runtime`** must be in agent **`availableRuntimes`**.
- Service account volume type **`serviceAccount`** (immutable); `roleRef.apiGroup` **`edgelet.iofog.org/v1`** (was `agent.datasance.com/v3`).
- System microservice **`controller`** in application `system-{agentName}`; user delete → **403**, user PATCH → **400**.
- **TCP bridge** connector `host` depends on target agent **router mode** and service type. A router is **required** (`routerMode` ≠ `none`) for `microservice` and `agent` services. **Interior** router: **`127.0.0.1`**. **Edge** router: **`edgelet.default.svc.bridge.local`** for host-network microservices and `agent` services; **`{appName}.{microserviceName}`** for pod-network microservices (removed `iofog`, `iofog_{uuid}`, and `edgelet.default.bridge.local`).
- Skupper router **`siteId`** removed from persisted **`tcpConnector`** / **`tcpListener`** entries in router microservice config (target router is implied by which router microservice holds the config).
- NATS system microservice env and config templates: **`NATS_SSL_DIR`** → **`NATS_TLS_DIR`**.
- Debug catalog image: **`ghcr.io/eclipse-iofog/node-debugger`** → **`ghcr.io/eclipse-iofog/debugger`** (seeders and `config.yaml`).

#### Removed APIs

- **EdgeResource** APIs, models, and RBAC.
- **Diagnostics**, **strace**, image **snapshot** / **download** APIs.
- All **`/api/v3/flow`** routes.

#### WebSocket exec — multi-session

- **Microservice exec REST removed** — `POST/DELETE /api/v3/microservices/:uuid/exec` and `…/system/:uuid/exec` no longer exist. Open exec with **direct WebSocket** only: `WS /api/v3/microservices/exec/:uuid` (or `…/system/exec/:uuid`).
- **5 concurrent exec sessions** per microservice (was 1 user exec WS per MS).
- **Per-session lifecycle** — closing one exec session deletes only that session row only (no microservice-level exec flag).
- **`execEnabled` removed** — dropped `microservices.exec_enabled` column and agent MS list field; exec attach is poll-driven only (`GET /agent/exec/sessions`).
- **Agent exec discovery** — new `GET /api/v3/agent/exec/sessions` when change tracking reports `execSessions: true`.
- **Agent exec WebSocket** — `WS /api/v3/agent/exec/microservice/:microserviceUuid/:sessionId` only; legacy `WS /api/v3/agent/exec/:microserviceUuid` with initial MessagePack pairing frame **removed**.
- **User session announce** — Controller sends **ACTIVATION** (type 5) to user with `{ sessionId, microserviceUuid }` on connect.
- **Fog debug** — `POST/DELETE /api/v3/iofog/:uuid/exec` unchanged (provisions debug system MS); interactive shell via `WS /api/v3/microservices/system/exec/:debugMsUuid` (system path — debug MS is a system microservice).

#### Authentication

- **`keycloak-connect` removed** — generic OIDC (`openid-client` + JWKS discovery).
- Keycloak-specific env removed: **`KC_*`**, **`auth.realm`**, **`auth.realmKey`**, realm public key.
- Canonical OIDC env: **`OIDC_ISSUER_URL`** (full issuer URL), **`OIDC_CLIENT_ID`**, **`OIDC_CLIENT_SECRET`**, **`OIDC_CONSOLE_CLIENT_ID`**, **`AUTH_MODE`** (`embedded` | `external`).
- Embedded issuer at **`{CONTROLLER_PUBLIC_URL}/oidc`** when `AUTH_MODE=embedded`.
- TLS env renamed: **`SSL_*`** → **`TLS_*`**; use **`CONTROLLER_PUBLIC_URL`** + **`TRUST_PROXY`** behind reverse proxies.
- Browser login: OAuth BFF (`GET /api/v3/user/oauth/authorize`) — not browser `POST /user/login`.
- Bootstrap admin: **`OIDC_BOOTSTRAP_ADMIN_USERNAME`**, **`OIDC_BOOTSTRAP_ADMIN_PASSWORD`** (embedded first boot).

#### EdgeOps Console (replaces ECN-Viewer)

- **Container-only ship** — no npm publish of `@datasance/iofogcontroller` or `@datasance/ecn-viewer`.
- **EdgeOps Console** static SPA embedded in the Controller image (replaces **`@datasance/ecn-viewer`** / **`@iofog/ecn-viewer`** npm package).
- Build flavors: **`datasance`** | **`iofog`** via **`EDGEOPS_CONSOLE_FLAVOR`** / **`EDGEOPS_CONSOLE_VERSION`**.
- Env renames (no aliases):

  | Remove | Canonical |
  |--------|-----------|
  | `VIEWER_URL` | **`CONSOLE_URL`** |
  | `VIEWER_PORT` | **`CONSOLE_PORT`** |
  | `ECN_VIEWER_PATH` | **`EDGEOPS_CONSOLE_PATH`** |
  | `OIDC_VIEWER_CLIENT_ID` | **`OIDC_CONSOLE_CLIENT_ID`** |
  | `AUTH_VIEWER_CLIENT_ENABLED` | **`AUTH_CONSOLE_CLIENT_ENABLED`** |

- Runtime **`controller-config.js`** uses **`consoleUrl`** (not `viewerUrl`); **`auth.*`** endpoints only — no `keycloak*` or `oidcIssuerUrl` keys in Console config.
- Dual-port default: API **51121**, Console **8008**.
- Status API field **`versions.ecnViewer`** retained for compatibility; value is the embedded Console version string.

#### Database and distribution

- **Greenfield schema** — **new install required**; no v3.7 → v3.8 database migrator.
- PKI: central router/NATS local CAs; legacy per-agent CAs migrated via one-time **rotation job**.
- **Node.js 24.x** required for dev and CI (was 16/18).
- Dual-mirror container images: **`ghcr.io/eclipse-iofog/controller`** and **`ghcr.io/datasance/controller`** from the **same commit SHA**; publish on **`v*` tags only** via repo variable **`IMAGE_REGISTRY`**.

### Added

- Embedded OIDC identity service with TOTP MFA (`mfaRequired` per auth group; all system groups default to MFA off on install).
- **`GET /api/v3/user/profile`** (embedded mode) — includes **`mfaEnabled`** for the authenticated user.
- **`POST /api/v3/auth/migration/export`** — one-way embedded → external IdP migration.
- **`POST /api/v3/auth/jwks/rotate`** — manual JWKS rotation (embedded mode).
- Built-in rate limiting on auth endpoints.
- HA BFF session store support for multi-replica Controller deployments.
- **NOTICE** file replaces per-file copyright headers.
- Neutral in-tree identity: RBAC **`iofog.org/v3`**, default namespace **`iofog`**, `package.json` name **`controller`**.
- NATS account/user rule **JWT Latin-1 validation** — rejects rules whose fields cannot be encoded in a NATS JWT (create/update on rules, applications, microservices, and NATS API).
- RBAC **route catalog utils** (`isPublicCatalogRoute`) — shared lookup of public routes from `rbac-resources.yaml` (empty verb list = no auth required).
- **Fog + service platform reconcile** — declarative router/NATS and service endpoint lifecycle replaces fire-and-forget `setImmediate` in `iofog-service.js` and `services-service.js`.
- Tables: **`FogPlatformSpecs`**, **`FogPlatformStatuses`**, **`FogPlatformReconcileTasks`**, **`ServicePlatformReconcileTasks`**, **`HubRouterConfigLocks`** (greenfield migrations amended for sqlite, mysql, postgres).
- **`platform-reconcile-worker-job.js`** — one worker, two DB-backed claim paths (fog + service); stale reclaim, exponential backoff, max attempts.
- **`fog-platform-sweep-job.js`** — periodic drift detection for fog and service platform state.
- **`GET /api/v3/iofog/{uuid}`** — optional **`platformStatus`** (`phase`, `generation`, `lastError`, conditions).
- **`POST /api/v3/iofog/{uuid}/reconcile`** and **`POST /api/v3/services/{name}/reconcile`** — manual retry after failed or stuck reconcile.
- Service **`provisioningStatus`** — hub semantics: **`ready`** when hub connector/listener and K8s Service reconcile succeed; edge TCP bridges converge asynchronously via fog platform reconcile fan-out.
- **K8s control plane:** hub **`iofog-router`** ConfigMap patches serialized via DB lock; K8s Service create/update/delete with LoadBalancer watch timeout.
- **`service-bridge-config.js`** — full recompute of service-derived TCP bridge config per fog on reconcile (preserves router base config).
- **SQLite single-node production hardening** — WAL + `busy_timeout` pragmas, reconcile task claim retry on `SQLITE_BUSY`, staggered startup for reconcile-heavy background jobs (`settings.jobStartupDelaySeconds`).
- **WebSocket exec & log session hardening** — quotas (**5 exec** / 5 log WS per resource), per-session exec lifecycle, 60s/120s pending timeouts, 8h exec max, 30s graceful drain, OTEL metrics, HA AMQP fail-fast, integration tests, swagger WS protocol docs, operator guide (`docs/operations/ws-sessions.md`).
- **Multi exec sessions** — `GET /api/v3/agent/exec/sessions`; agent exec WS `…/agent/exec/microservice/:uuid/:sessionId`; user ACTIVATION with `sessionId`; `MicroserviceExecSessions` table; `execMaxConcurrentPerResource` config (default **5**).
- **WebSocket relay production** — unified **`WsRelayTransport`** abstraction; cross-replica exec/log relay backend selected at startup by **`nats.enabled`** (`NATS_ENABLED`): **AMQP** router pool (8 connections per replica, overflow recovery, sendable gating) when `false`, **NATS Core** pub/sub on platform hub (`controller-relay` account) when `true`. Fail-fast activation on both transports; log backpressure drops `LOG_LINE` under pressure. Config: `server.webSocket.relay.amqp.*`, `server.webSocket.relay.nats.*`. No new relay env var; HA swagger/docs updated per R112.
- **ransaction safety** — unified **`runInTransaction()`** write path for API, jobs, and WebSocket cleanup; **`fakeTransaction`** and **`bypassQueue`** removed; **`ReconcileOutbox`** transactional outbox with background drainer; SQLite priority write queue (`interactive` > `background`); mysql/postgres reconcile task claims use **`FOR UPDATE SKIP LOCKED`**; OTEL DB metrics and ops runbook (`docs/operations/database-transactions.md`). **Breaking: internal only** — no agent wire or public REST shape changes.
- **— pre-close transaction audit** — fixes SQLite hangs from nested `generateTransaction` (`certificate-service` → `SecretService` tx propagation), JTI cleanup job queue bypass, OAuth interaction OIDC reads outside tx, external-mode user IdP HTTP outside tx, service platform LoadBalancer watch outside long tx; extended grep gates and unit tests. threads optional `transaction` through `cert.js` `loadCA` / `getCAFromK8sSecret` / `getCAFromInput` so fog platform reconcile no longer deadlocks on SQLite when signing site-server certs after router-site-ca. NATS hub ConfigMap cluster routes, StatefulSet rollout, and JWT bundle K8s patches moved outside DB transaction bodies in `nats-service.js` (phased reconcile + `afterCommit` deferral when called from `reconcileFog`). HashiCorp Vault HTTP for secret/configmap/registry create/update/delete deferred via `transaction.afterCommit` (`vault-transaction-helper.js`); DB rows use internal encryption during tx, vault store/delete after commit. splits `FogPlatformService.reconcileFog` into phased background transactions (`prepare` → `certPrep` → NATS self-tx → `platform` → `finalize`) mirroring service-platform reconcile — no single tx spans cert generation, NATS, and router reconcile end-to-end. AMQP router cert provisioning in one transaction; agent CA endpoint without pointless DB tx; removed unused services-service TCP bridge K8s-in-tx helpers (operator CRUD uses enqueue + service-platform reconcile only); OIDC provider adapter routed through write queue.
- **unified ALS transaction context** — `runWithTransactionContext` registers existing Sequelize transactions in AsyncLocalStorage; `generateTransaction` uses it for explicit-tx and ALS-inject paths so nested `runInTransaction()` reuses the parent writer on SQLite instead of enqueueing a second transaction.
- **NATS phased reconcile** — `ensureNatsForFog` splits into `nats.ensure.certPrep` (certs + JetStream key), `nats.ensure.authPrep` (JWT bundle + sys-user creds), and `nats.ensure.topology` (instance, mounts, microservice) short background transactions; K8s hub routes remain post-tx. `reconcileFogNats` calls `ensureNatsForFogPhased` / `cleanupNatsForFogPhased` instead of one monolithic `fogPlatform.natsEnsure` tx.
- **enforcement grep gates** — extended `transaction-grep-gates.test.js` for managers-never-enqueue, cert utils branch, K8s-outside-tx (nats + service-platform), vault afterCommit, volume-mount association tx, phased fog platform labels, OIDC adapter queue routing, JTI cleanup via runner.
- **first-fog integration + close docs** — `test/src/integration/first-fog-reconcile-sqlite.test.js` (gate: `RUN_INTEGRATION=1`); ops/architecture docs for R126–R135; plan close checklist updated for integration + load probe.
- **unwrap internal `_`** — `iofog-service.js` internal helpers (`_handleRouterCertificates`, `_deleteFogRouter`, router/TCP/HAL/Bluetooth/NATS helpers) export plain functions; callers in `fog-platform-service` and sweep jobs pass explicit `transaction` from phased orchestrators. Public API entrypoints remain wrapped with `generateTransaction`.

### Fixed

- **Agent fog-token auth hang (SQLite)** — `checkFogToken` updated `lastActive` via `FogManager.updateLastActive` without passing the open Sequelize transaction on a single-connection pool (`pool.max: 1`), deadlocking the write queue after provision when Edgelet first called JWT-authenticated routes (`PATCH /agent/config`, `GET /agent/registries`, etc.).
- **WebSocket audit event logging (SQLite)** — `persistAuditEvent` (`PRIORITY_BACKGROUND`) reused a committed parent transaction from AsyncLocalStorage when `createWsConnectEvent` ran in `setImmediate` after the log-session handler committed, causing `commit has been called on this transaction` errors. Background `runInTransaction` on SQLite now always enqueues a fresh transaction.
- **WebSocket log/exec session deadlock (SQLite)** — log and exec handlers awaited NATS relay setup inside the open interactive transaction; relay hub lookup enqueues a background transaction on the single SQLite connection and deadlocked. Relay setup now runs in `setImmediate` after DB work commits; relay cleanup callbacks open fresh transactions instead of capturing the handler transaction.
- **WebSocket exec/log session cleanup race (postgres / NATS relay)** — concurrent teardown paths (pending timeout + disconnect, NATS CLOSE + CLOSE ack, relay callback + `ws.on('close')`) reused one Sequelize transaction via AsyncLocalStorage, causing `commit has been called on this transaction` on session row delete. Exec and log cleanup are deduplicated per `sessionId`, use fresh background transactions, pending timeouts only close sockets, and relay CLOSE acks no longer trigger DB teardown.
- **WebSocket exec/log cross-replica pairing** — pending timeouts no longer require a local `session.agent`; user pods mark `remoteAgentPaired` via relay delivery hooks and DB fallback (`agentConnected`). Agent pods publish **ACTIVATION** (exec) and **LOG_LINE** user notifications via NATS/AMQP relay when the user is on another replica. Same-replica log “agent connected” notify uses **LOG_LINE** (not `LOG_START` + embedded message). **`ws_pending_pairings`** and **`ws_pairing_duration_ms`** metrics are recorded from user connect through pairing completion or timeout. Cross-replica paired sessions use **max/idle duration** (not pending timeout) in periodic cleanup; agent disconnect on an agent-only pod relays **CLOSE** (exec) or **LOG_LINE** (log) to the user pod and detaches local state without deleting the DB row.
- **WebSocket cross-replica exec activation** — `setupExecMessageForwarding` read `shouldUseRelay` before `enableForSession`, so agent-only pods skipped relay **ACTIVATION** and user notify on first connect (log setup was already correct). Info logs added for log session user/agent disconnect, full cleanup, and local detach.
- **WebSocket exec/log orphan session cleanup (multi-replica HA)** — agent partial disconnect no longer triggers solely because relay is enabled; teardown uses DB `userConnected` (not stale `remoteUserPaired`). Full DB delete when both sides are gone. Concurrency limits raised to **5** per resource; `GET /agent/logs/sessions` / `GET /agent/exec/sessions` count or list only `userConnected: true` rows. Reconcile job immediately removes rows with both flags false. Same-replica user disconnect still full-cleans when the agent socket is local.
- **WebSocket protocol heartbeat (exec + log)** — Controller sends RFC 6455 **Ping** frames on all four session sockets (user/agent, exec/log) every **`WS_PING_INTERVAL`** (default 30s). Keeps idle agent log/exec streams alive through Edgelet read deadlines and ingress; browsers auto-respond with Pong. Application **`CONTROL/keepalive`** on user exec unchanged (EdgeOps Console contract). No server-side pong-timeout terminate in v1.
- **Volume mount manager transaction propagation** — `VolumeMountingManager.findOne` / `findAll` passed `transaction` as a second Sequelize argument instead of inside the options object, so NATS fog reconcile could create a volume mount in an open transaction then fail to link it (`nats-server-conf-* not found`). Reads now honor the parent transaction like `BaseManager`.
- **Volume mount service transaction propagation** — `VolumeMountService.linkVolumeMountEndpoint` / `unlinkVolumeMountEndpoint` passed `transaction` as a second Sequelize argument to `getFogs` / `addVolumeMount` / `removeVolumeMount` instead of inside the options object, causing NATS fog reconcile to hang when linking volume mounts after auth bootstrap.
- **Fog platform reconcile stale errors** — `reconcileFogPrepare` clears `lastError` when entering `Progressing` so prior `SQLITE_BUSY` does not mask current reconcile state.
- **Fog platform NATS provisioning hang (SQLite)** — `reconcileFogNats` calls `ensureNatsForFogDb` directly in a background transaction (no `ensureNatsForFog` re-wrap). `generateTransaction` inlines the active AsyncLocalStorage transaction instead of enqueueing nested `runInTransaction`; duck-typed Sequelize transaction detection; `NatsConnectionManager.findAllWithNats` and `VolumeMappingManager.findAll` pass `transaction` inside Sequelize options. Fixes deadlock after router cert prep when provisioning hub NATS on first fog.
- NATS relay and AMQP router connection resolvers — **Remote CP** uses Edgelet bridge DNS then DB host only (no `*.svc.cluster.local`); **Kubernetes CP** uses `nats-server.{namespace}.svc.cluster.local` / `router.{namespace}.svc.cluster.local` with DB host fallback; connect failures log and throw aggregate errors for all attempts; relay log messages are transport-aware.
- NATS relay **`controller-relay` creds loading** — read Opaque secret values as plain UTF-8 `.creds` text (matches `nats-service.js` and DB storage); fixes **`unable to parse credentials`** on hub connect when `NATS_ENABLED=true`.
- NATS platform relay identity renamed to account/user **`controller`** with rules **`controller-account`** / **`controller-user`**; **`GET /nats/accounts/controller/users/controller/creds`** supported for operator cred export.
- Exec AMQP relay re-attaches queue receivers whenever user or agent WebSocket connects (fixes user-first sessions where ACTIVATION and STDIN never reached Edgelet); ACTIVATION is resent on agent WS reconnect.
- Controller register accepts optional **`schedule: 0`**; server always enforces schedule **0** on create, re-register, and **`PATCH /api/v3/microservices/system/:uuid`** for controller workloads.
- Agent version command (**`GET /api/v3/agent/version`**) refreshes the provision key on each pull instead of returning a stale or deleted key.
- Controller AMQP certificate provisioning uses shared **`default-router-local-ca`** instead of per-fog router local CA secret names.
- Central local CAs (`default-router-local-ca`, `default-nats-local-ca`) are ensured on first agent provision (or via operator direct import before first agent), not at Controller boot — allows custom local CAs before agent deployment.
- Fog teardown drops obsolete per-fog **`nats-local-ca-*`** and **`router-local-ca-*`** secret names from cleanup lists.
- OIDC discovery with **`AUTH_INSECURE_ALLOW_HTTP`** uses the supported `openid-client` insecure-request hook for local **`http://`** issuers.
- **Postgres OAuth/session expiry (TIMESTAMPTZ)** — greenfield postgres migration uses **`TIMESTAMPTZ`** for all temporal columns; Sequelize **`timezone: '+00:00'`** on postgres/mysql providers so auth interaction, BFF session, and certificate/heartbeat date comparisons are UTC-correct regardless of host **`TZ`**. OIDC adapter upsert uses **`conflictFields: ['model', 'record_id']`** for postgres **`ON CONFLICT`**.
- **Cross-DB TEXT column defaults** — removed **`DEFAULT`** from **`TEXT`** columns (`Fogs.warning_message`, `RbacRoles.kind`, `RbacRoleBindings.kind`) in sqlite/mysql/postgres greenfield migrations; Sequelize model **`defaultValue`** applies on insert (fixes MySQL **`ER_BLOB_CANT_HAVE_DEFAULT`** in strict mode).
- **Postgres reconcile outbox enqueue** — `ReconcileOutboxManager.enqueue` uses find-first dedup (postgres aborts transactions on duplicate insert); processed rows with the same idempotency key are re-opened for drain; insert races use a savepoint on postgres.
- **Fog delete reconcile** — platform worker runs delete when status phase is **`Deleting`** even if task reason is still spec/manual-retry; **`reconcileFog` skip → delete** fallback; delete enqueue preempts **`in_progress`** tasks; delete failures keep phase **`Deleting`**; shorter delete-task staleness reclaim (default 60s).
- **Fog delete NATS cleanup (postgres)** — `cleanupNatsForFog` reuses the caller transaction when provided (fixes postgres hang/deadlock from nested tx); NATS cleanup runs before microservice deletes in `_processDeleteCommand`.
- **MySQL `MicroserviceHealthChecks.interval`** — quote reserved column name as **`` `interval` ``** in mysql migration (fixes **`ER_PARSE_ERROR`** on greenfield install).
- **MySQL `MicroserviceExecSessions.session_id`** — use **`VARCHAR(255) UNIQUE`** instead of **`TEXT UNIQUE`** (fixes ignored **`ER_BLOB_KEY_WITHOUT_LENGTH`** and subsequent **`ER_NO_SUCH_TABLE`** on index creation); model aligned to **`STRING(255)`**.
- **MySQL RBAC TEXT unique keys** — remove inline **`TEXT UNIQUE`** on **`RbacRoles.name`** / **`RbacRoleBindings.name`** (keep **`UNIQUE KEY … (name(255))`**); prefix **`RbacServiceAccounts`** composite unique index with **`name(255)`** (fixes greenfield **`ER_FK_CANNOT_OPEN_PARENT`** / blob-key errors).
- Embedded OAuth BFF builds the in-process issuer client from local metadata and trusts listener TLS material (**`TLS_PATH_*`** / **`TLS_BASE64_*`**) for token exchange — fixes **`fetch failed`** on **`GET /api/v3/user/oauth/authorize`** with self-signed HTTPS certs without **`NODE_EXTRA_CA_CERTS`**.
- Provisioning key and **`GET /api/v3/agent/cert`** derive **`caCert`** from listener TLS material (**`TLS_PATH_*`** / **`TLS_BASE64_*`**) via shared **`tls-config`** — always base64-encoded for Edgelet trust store; fixes empty **`caCert`** when legacy **`SSL_CERT`** / **`INTERMEDIATE_CERT`** were unset.
- Config keys **`auth.bootstrap.adminUsername`** / **`adminPassword`** renamed to **`auth.bootstrap.username`** / **`password`** (**`OIDC_BOOTSTRAP_ADMIN_*`** env vars unchanged).
- Microservice create/update **strips** user-supplied **`serviceAccount`** volume mappings instead of rejecting them — allows GET → PATCH round-trips; system still injects the canonical binding.
- OIDC middleware **skips Bearer validation** on public catalog routes (e.g. **`GET /api/v3/status`**, **`GET /api/v3/architectures/`**, OAuth BFF) so agent/controller tokens on health checks no longer spam JWKS warnings.
- TCP bridge background provisioning resolves agent router mode via **`RouterManager.findOne`** (fixes **`TypeError`** when **`fakeTransaction`** is used in background jobs).
- TCP bridge / router provisioning **background error logging** uses pino object-first `{ err, msg, … }` so failures are no longer logged as empty errors.
- Router microservice **`siteConfig.platform`** defaults to **`edgelet`** (was **`docker`**) when the agent uses the Edgelet runtime.
- Boolean env vars (`TRUST_PROXY`, `SERVER_DEV_MODE`, `DB_USE_SSL`, `VAULT_ENABLED`, `ENABLE_TELEMETRY`, and other mapped flags) are parsed consistently from Kubernetes string values (`true`/`false`, `1`/`0`) via shared **`config.getBoolean()`** — fixes startup crash when **`TRUST_PROXY=true`** was passed as a string to Express.
- Postgres/MySQL SSL reads canonical **`DB_SSL_CA`** (via config) instead of undocumented **`DB_SSL_CA_B64`**; **`database.*.useSSL`** config key honored (was **`useSsl`** typo).
- Spurious **`routerMode`** / **`natsMode`** **`none`** on fog list/get when runtime rows were pending — read path now falls back to **`FogPlatformSpecs`** during reconcile.
- **`PATCH /api/v3/iofog/{uuid}`** on system fogs with full config (potctl redeploy) — **400** **`Invalid NATS mode 'undefined'`** when `natsMode` was omitted from PATCH body.
- Partial fog delete orphans when router/NATS teardown failed mid-flight — delete is async via platform reconcile **`Deleting`** phase.
- Service provisioning races and lost hub ConfigMap updates under multi-Controller — serialized hub lock and DB-backed service reconcile tasks.
- Dual writers to router microservice bridge config from fog create/update and service create/update/delete — single full-recompute path on fog reconcile.
- SQLite startup lock contention on single-controller deployments — WAL + `busy_timeout` pragmas on connect, `withDbBusyRetry` on fog/service/NATS task claims, staggered reconcile-heavy job startup.
- **`reconcileFog` transaction parameter** — removed unused `options` argument so worker-decorated calls receive the transaction correctly.
- **NATS auth post-commit orchestration** — account/user rule reissue and application NATS orchestration run in background `PRIORITY_BACKGROUND` transactions after API commit; no longer inherit committed ALS transactions (`commit has been called on this transaction`).
- **NATS resolver bundle ordering** — hub + leaf JWT bundles rebuild only after reissue/revocation commits; outbox enqueue removed from eager `scheduleReissueFor*` paths.
- **Application NATS rule / disable** — `_scheduleApplicationNatsOrchestration` post-commit with guaranteed outbox enqueue on success (R139).
- **Microservice NATS PATCH** — normalized `natsConfig` gates enable/disable/rule change; resolver bundle uses fresh account JWT reads; idempotency keys include `authGeneration` / `microserviceUuid` (R137, R140, R142).
- **User rule fan-out** — `reissueForUserRule` covers all `NatsUserManager` rows by rule id including Bearer users; revocations propagate (R143).
- **Fog router MS upstream** — router microservice config built from live router DB + connections, not stale persisted JSON; upstream topology change forces persist (R144, R145).
- **Downstream fog fan-out** — upstream interior-router or server-NATS host/port change enqueues downstream platform reconcile (R146).
- **`upstreamNatsServers` preserve-on-omit** — PATCH omitting `upstreamNatsServers` preserves existing NATS upstream connections (R147).

### Changed

- Embedded auth login MFA challenge — users with enrolled TOTP (**`mfaEnabled`**) are always prompted for TOTP at login, including voluntary My Account enrollment when all groups have **`mfaRequired: false`**. Group **`mfaRequired`** still forces enrollment for members who have not enrolled.
- OpenTelemetry SDK dependencies bumped to **0.219.x**; telemetry init simplified (removed custom resource detector wrapper).
- **`js-yaml`** bumped to **4.2.0**.

### Removed

- v3.7 legacy field-agent wire protocol and deprecated agent field names.
- npm package distribution of Controller and ECN-Viewer.
- EdgeResource, diagnostics, strace, and legacy flow APIs.
- Keycloak-specific configuration and `keycloak-connect` dependency.
- `processedMessages`, `messageSpeed`, and dual-read aliases for deprecated agent fields.

---

## [v3.0.0] - 11-05-2022

### Features

* Updated ecn-viewer to v3.0.2
* Updated job schedular logic
* Removed sentry from the code (#744)
* Removed sentry and analytics from the code as they were obsolete.
* Updated the down  migration of TrackingEvent table
* Added timeZone in agentConfig
* Removed node 10 tests and added node 16 tests
* Removed node 12
* Minimum node version is now >= 12
* Updated Docker Node.js version to Gallium
* Updated API to use name instead of uuid as primary identifier
* Allow password update without sending email

## [v3.0.0-beta1] - 13-08-2021

### Features

* Update ECN Viewer version to 2.0.1

### Bugs
* Fixed issue when rebuild flag was not set to true when images are updated
* Fixed issue when microservice states were inconsistent on moving from one agent to another

## [v3.0.0-alpha1] - 24 March 2021

* Add Edge Resources API endpoints and functionality
* Add Application Templates API endpoints and functionality
* Add Applications API endpionts
* Use LiquidJS templating engine for any incoming request
* Update Docker Node.js version to Fermium
* Add UDP port mapping support

## [v2.0.1] - 2020-10-23

#### Features

* Return microservice download percentage

### Bugs

* Fix default available disk threshold being too high
* Replace Winston logger with Pino
* Make flowId query param optional for GET microservices endpoint

## [v2.0.0] - 2020-08-05

### Features

* Add graceful shutdown of servers when SIGTERM is received
* Add plugin support for Public Port allocation

## [v2.0.0-rc1] - 2020-04-28

### Features

* Volume mapping types
* Add logic to initDB to prevent CLI command to override values configured using env variables
* Remove connector from iofog-controller
* Update ECN Viewer
* Make system images configurable
* Add versions to status

### Bugs

* Fix migration column name
* Check for Agent duplicate name
* Fixed updating proxy config when an agent is deleted
* Set agent/ms status to UNKNOWN


## [v2.0.0-beta2] - 2020-04-06

### Features

* Sort ioFog and Microservice list response
* Updated default value of dockerPruningFreq to 1
* Add system query param to /iofog-list endpoint
* Changed router images to `iofog/router`
* Update messageSpeed datatype to float
* Update diskThreshold to availableDiskThreshold

### Bugs

* Check for reserved ports
* Only log error and warnings
* Bump ECN Viewer version
* Fix list agents query param logic


## [v2.0.0-beta] - 2020-03-12

No changes

## [v2.0.0-alpha] - 2020-03-11

### Features

* Added endpoint to return public ports
* Add agent docker pruning endpoint
* Support websocket proxy
* Added rotation to log files
* Allow creation of microservice without catalog item
* Bump ECN Viewer to 1.0.4
* Support mixed k8s and non-k8s flows

### Bugs

* Throw error if router host is not provided
* Fix update microservice image command
* Fixed proxy deletion bug
* Fixed the bug for moving msvcs to new Agent
* Fix optional catalog-item in provisioning check of microservices
* Fixed k8s get pod issue
* Fixed `ProviderFailed` on k8s deployments
* Removed HA dependencies
* Fix catalog item id validation if no image provided
* Always return populated array for k8s get node addresses
* Fixed k8s deployment bug
* Add CLI support for microservice without catalog item
* Allow patch without catalogitem

## [v1.2.1] - 2019-07-13

### Features

* Return Agent's external IP for Kubelet
* Add uptime to status endpoint

### Bugs

* Requests not failing if with additional properties

## [v1.1.1] - 2019-07-03

### Features

* Added support for setting and passing through environment variables in docker containers at runtime (see iofog-controller CLI)
* Added support for overriding container CMD directives at runtime (see iofog-controller CLI)
* Added capability to return a microservice's public url when a public port is set
* New metrics being tracked:
  * Total CPU usage
  * Available disk
  * Available memory
* Controller Docker images now build from iofog-docker-images for stability

### Bugs

* Update microservice did always get picked up by Agent
* High CPU usage when Controller was running for couple of weeks
* Fixed log rotation (should work infinitely now)
* Fixed regression where Ports public directive was not honored

## [1.0.28](https://github.com/ioFog/Controller/releases/tag/1.0.28) (2018-12-14

## [1.0.27](https://github.com/ioFog/Controller/releases/tag/1.0.27) (2018-12-06)

### Features

* **npm-scripts:** allow to use only one image on catalog item creation ([#415](https://github.com/ioFog/Controller/issues/415)) ([2a3e5d4](https://github.com/ioFog/Controller/commit/2a3e5d4))
* **npm-scripts:** init db automatically after installation ([#413](https://github.com/ioFog/Controller/issues/413)) ([a77bea3](https://github.com/ioFog/Controller/commit/a77bea3))

### Bug Fixes

* **tests:** rename logLimit -> logSize ([#416](https://github.com/ioFog/Controller/issues/416)) ([7b6b310](https://github.com/ioFog/Controller/commit/7b6b310))
* **transactions:** fix transaction validation if last method's arg is undefined ([#414](https://github.com/ioFog/Controller/issues/414)) ([5369b05](https://github.com/ioFog/Controller/commit/5369b05)

## [1.0.26](https://github.com/ioFog/Controller/releases/tag/1.0.26) (2018-11-30)

## [1.0.25](https://github.com/ioFog/Controller/releases/tag/1.0.25) (2018-11-30)

## [1.0.24](https://github.com/ioFog/Controller/releases/tag/1.0.24) (2018-11-26)

## [1.0.23](https://github.com/ioFog/Controller/releases/tag/1.0.23) (2018-11-26)

## [1.0.22](https://github.com/ioFog/Controller/releases/tag/1.0.22) (2018-11-26)

## [1.0.21](https://github.com/ioFog/Controller/releases/tag/1.0.21) (2018-11-24)

## [1.0.20](https://github.com/ioFog/Controller/releases/tag/1.0.20) (2018-11-24)

## [1.0.19](https://github.com/ioFog/Controller/releases/tag/1.0.19) (2018-11-22)

## [1.0.19](https://github.com/ioFog/Controller/releases/tag/1.0.19) (2018-11-21)

## [1.0.16](https://github.com/ioFog/Controller/releases/tag/1.0.16) (2018-11-21)

## [1.0.15](https://github.com/ioFog/Controller/releases/tag/1.0.15) (2018-11-19)

## [1.0.14](https://github.com/ioFog/Controller/releases/tag/1.0.14) (2018-11-14)

## [1.0.0](https://github.com/ioFog/Controller/releases/tag/1.0.0) (2018-10-30)


[v3.8.3-rc.3]: https://github.com/eclipse-iofog/Controller/compare/v3.8.3-rc.2...v3.8.3-rc.3

[v3.8.3-rc.2]: https://github.com/eclipse-iofog/Controller/compare/v3.8.3-rc.1...v3.8.3-rc.2
[v3.8.3-rc.1]: https://github.com/eclipse-iofog/Controller/compare/v3.8.2...v3.8.3-rc.1
[v3.8.2]:      https://github.com/eclipse-iofog/Controller/compare/v3.8.1...v3.8.2
[v3.8.1]:      https://github.com/eclipse-iofog/Controller/compare/v3.8.0...v3.8.1
[v3.8.0]:      https://github.com/eclipse-iofog/Controller/releases/tag/v3.8.0
