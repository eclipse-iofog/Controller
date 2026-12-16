# Controller

Controller is the control plane for Eclipse ioFog and Datasance PoT. It orchestrates Edgelet nodes, microservices, routing (Skupper router), NATS messaging, RBAC and certificates, and serves the EdgeOps Console. Since v3.8 it supports Edgelet nodes only; v3.7 field agents are not supported.

The same git tree is published to `eclipse-iofog/Controller` and `Datasance/Controller` at the same commit. The two differ only by build flavour (CI variables and build args such as `CONTROLLER_DISTRIBUTION`, `RBAC_API_VERSION`, `IMAGE_REGISTRY`), never by source code. See `CONTRIBUTING`.

## Layout

```
src/server.js, src/main.js   API server and process entry points
src/routes/                  REST routes
src/controllers/             request handlers
src/services/                business logic (agents, NATS, network topology, keys, ...)
src/data/                    Sequelize models, managers, migrations
src/schemas/                 request validation schemas
src/middlewares/             auth, RBAC, auditing
src/websocket/               exec and log sessions
src/config/                  config.yaml, env mapping, RBAC system roles
src/vault/                   secret store providers
test/                        unit and integration tests (Mocha)
docs/                        operator docs; swagger.yaml / swagger.json
scripts/                     init, start, test runner, RBAC audit, route inventory
```

## Build and test

- Node version: `engines.node` in `package.json` (24.x).
- Install: `npm install`. Run locally: `npm run start-dev`, or `npm run dev:embedded` to build the console and start the server.
- Lint: `npm run lint` (standard). Tests: `npm test`; `npm run test:all` for the full suite.
- Integration tests are opt-in: `RUN_INTEGRATION=1 npm run test:integration:first-fog` and `npm run test:integration:fleet-models`.
- When routes change, update `docs/swagger.yaml` and run `npm run swagger` (uses Docker) to regenerate `docs/swagger.json`. Commit both.
- CI runs lint, test and audit, then a Docker build. Images are published only on `v*` tags.

## Rules

- Branch from `develop`; pull requests target `develop`.
- Follow `coding-style.md`: kebab-case file names, two-space indentation, braces on every block, no trailing whitespace. A licence header goes at the top of every file.
- Schema changes need migrations under `src/data/migrations/` for all three databases: `sqlite`, `mysql` and `postgres` (see the README there).
- RBAC: every new route needs an entry in `src/config/rbac-resources.yaml`. `node scripts/rbac-audit.js` must pass; it fails on unmapped routes and on stale entries.
- After changing `package-lock.json`, the `sqlite3` version or the embedded console version (`EDGEOPS_CONSOLE_VERSION`), update `sbom.json` if needed, run `make sbom` (needs Go and `npm ci`) and commit the four SBOM files; CI runs `make sbom-check`.
- User-facing changes get a `CHANGELOG.md` entry under `[Unreleased]`. Write plain sentences about behaviour and bold the area name (`**NATS topology**`).
- Security fixes name the advisory IDs (GHSA-…) and say what remains affected, as earlier entries do.
- Base image digests are pinned; `scripts/check-dockerfile-digests.sh` must pass after a refresh.
- Comments and docs stay in product terms. Distribution-specific strings come from build flavour, never from code branches.

## Security

Report vulnerabilities through the Eclipse Foundation process; never in public issues, commits or pull requests. Never commit credentials, tokens or real certificates; test fixtures use generated ones.
