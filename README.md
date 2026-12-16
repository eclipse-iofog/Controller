# Controller

[![CI](https://github.com/eclipse-iofog/Controller/actions/workflows/ci.yaml/badge.svg)](https://github.com/eclipse-iofog/Controller/actions/workflows/ci.yaml)
[![Release](https://github.com/eclipse-iofog/Controller/actions/workflows/release.yaml/badge.svg)](https://github.com/eclipse-iofog/Controller/actions/workflows/release.yaml)
[![Version](https://img.shields.io/github/v/release/eclipse-iofog/Controller?include_prereleases)](https://github.com/eclipse-iofog/Controller/releases)
[![Node.js](https://img.shields.io/badge/node-24.x-brightgreen.svg)](https://nodejs.org/)
[![License](https://img.shields.io/badge/License-EPL--2.0-blue.svg)](LICENSE)
[![Ship](https://img.shields.io/badge/ship-container-blue.svg)](Dockerfile)
![Supports amd64 Architecture][amd64-shield]
![Supports aarch64 Architecture][arm64-shield]

[arm64-shield]: https://img.shields.io/badge/aarch64-yes-green.svg
[amd64-shield]: https://img.shields.io/badge/amd64-yes-green.svg

**Upstream:** [eclipse-iofog/Controller](https://github.com/eclipse-iofog/Controller) · **Datasance mirror:** [Datasance/Controller](https://github.com/Datasance/Controller)

Controller is the control plane for a fleet of [Edgelet](https://github.com/eclipse-iofog/edgelet) nodes. It manages nodes, applications and microservices, routing, NATS messaging, RBAC and certificates. Since v3.8 it supports Edgelet nodes only; the v3.7 field agent is not supported.

See [CONTRIBUTING](CONTRIBUTING) for the dual-mirror repository model, CI/release workflows, and per-mirror GitHub Actions variables.

## Platforms

| Artifact | amd64 | arm64 | Notes |
|----------|-------|-------|-------|
| Container image | yes | yes | Primary distribution |
| Local dev (Node 24) | yes | yes | `npm run start-dev` |

## Quick start (container)

Pull a release image from the registry that matches your product line. Replace `<version>` with a release tag, then run Controller with the API on **51121** and EdgeOps Console on **8008**:

### Eclipse ioFog

```bash
docker run -d --name controller \
  -p 51121:51121 \
  -p 8008:8008 \
  ghcr.io/eclipse-iofog/controller:<version>
```

### Datasance PoT

```bash
docker run -d --name controller \
  -p 51121:51121 \
  -p 8008:8008 \
  ghcr.io/datasance/controller:<version>
```

Verify the API:

```bash
curl -s http://localhost:51121/api/v3/live | head
```

Open EdgeOps Console at `http://localhost:8008`. For production, set `CONTROLLER_PUBLIC_URL`, TLS and an external database (MySQL or PostgreSQL). See [Documentation](#documentation).

Images publish to `${IMAGE_REGISTRY}/controller` on **`v*` tags only**; both mirrors build from the **same commit SHA**. See [CONTRIBUTING](CONTRIBUTING) for CI variables.

## Edgelet

Controller manages Edgelet nodes only. Use the Edgelet release that the Controller release notes pair with your Controller version. Builds and tags are identical on both mirrors.

| Channel | GitHub repo | Container image |
|---------|-------------|-----------------|
| Eclipse (canonical) | [eclipse-iofog/edgelet](https://github.com/eclipse-iofog/edgelet) | `ghcr.io/eclipse-iofog/edgelet:<tag>` |
| Datasance mirror | [Datasance/edgelet](https://github.com/Datasance/edgelet) | `ghcr.io/datasance/edgelet:<tag>` |

Install Edgelet on each node, point it at the Controller and provision it:

```bash
curl -fsSL https://github.com/eclipse-iofog/edgelet/releases/download/<tag>/install.sh -o install.sh
chmod +x install.sh
sudo ./install.sh --version=<tag>
edgelet config --a http://<controller-host>:51121/api/v3/
edgelet provision <provisioning-key>
```

On the Datasance mirror, download `install.sh` from `https://github.com/Datasance/edgelet/releases/download/<tag>/install.sh`. Edgelet docs: [eclipse-iofog/edgelet](https://github.com/eclipse-iofog/edgelet/blob/main/docs/edgelet/README.md).

## Full platform install

For a full platform install, use the CLI for your product line:

| Product | CLI | Documentation |
|---------|-----|---------------|
| Eclipse ioFog | [iofogctl](https://github.com/eclipse-iofog/iofogctl) | [Eclipse ioFog docs](https://docs.iofog.org/) |
| Datasance PoT | [potctl](https://github.com/Datasance/potctl) | [Datasance docs](https://docs.datasance.com/) |

## CLI

The container and npm package expose the **`iofog-controller`** CLI:

```bash
iofog-controller <command> <action> [options]
iofog-controller --help
```

## Local development

Requires **Node.js 24.x** (`nvm use 24`):

```bash
npm ci --legacy-peer-deps
npm run dev:embedded
```

API: `http://localhost:51121` · Console (embedded or split): set `CONSOLE_URL` when running EdgeOps Console separately.

## Documentation

The reference docs are in [docs/](docs/README.md). Start with [Controller architecture](docs/architecture.md) and [Controller configuration](docs/controller-config.md). The HTTP API is described in [docs/swagger.yaml](docs/swagger.yaml).

## License

[EPL-2.0](LICENSE). See [NOTICE](NOTICE) for attribution.
