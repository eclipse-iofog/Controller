# Names in the docs

Snapshot of the documentation-relevant names from Datasance company-knowledge (`core/glossary.md`, main `aafe3f6`, 2026-12-13). company-knowledge is the source of truth. If it and this file differ, company-knowledge wins; update this file in its own pull request.

## Use these names

| Use | Never | Notes |
| --- | --- | --- |
| PoT | Platform of Things, Platform of Everything, "PoT stands for" | A name only. Never expanded. Site scope only (see "Component scope"). |
| Edgelet | Agent, PoT Agent, ioFog Agent, Edge Agent, field agent | The node agent and container runtime, one binary. "node agent" is fine as a description. Legacy "Agent" is the v3.7-and-earlier field agent; name it only in migration and archive pages. |
| potctl | POTCTL, Potctl, fleet CLI | Lower case, also at the start of a sentence (rephrase if it looks odd). |
| iofogctl | (in Datasance pages) | The upstream Eclipse ioFog CLI. Use it only on the "Eclipse ioFog users" page, in migration notes and in vendor-neutral component pages that already use it. |
| EdgeOps Console | ECN Viewer, ECN-Viewer, the web UI, the graphical console | The web console embedded in the Controller. |
| Controller, control plane | | The Controller is the current control plane. |
| node API | Agent API (in prose) | The Controller's API for nodes, routes under `/api/v3/agent`. Write the route as code. |
| AI Model Catalog, AI Knowledge Catalog | Edge AI catalogs | Core platform functions of the Controller and Edgelet. |
| Datasance Edge AI | | A product area: inference servers and Edge AI solutions. Not the catalogs. |
| ONNX inference server (`ai-inference-onnx`) | | Released, v0.1.0. Say the version when you describe it. |
| Eclipse ioFog | ioFog alone in formal text | The upstream project. In full at least at first mention on a page. |
| enterprise open source | open-core, open core, "fully open source" | The business model, if a page ever needs it. Docs rarely do. |
| NATS | NATs, Nats | |
| Edgelet Kube (prose), `edgelet-kube` (binary, module, package) | edgelet-kube in prose | Only where its own repo documents it. Check its release status first. |

## Code and paths

- Write names in code exactly as the code spells them: `edgelet`, `potctl`, `iofog-operator`, `datasance.com/v3`.
- In the docs repo, write `potctl`, `ghcr.io/datasance` and `datasance.com/v3` directly in new pages. The old `{CLI_NAME}`, `{REGISTRY}` and `{{API_VERSION}}` variables still render but go as pages are rewritten.

## Component scope

Component pages are vendor-neutral (decision C2, see `contract.md`, section 7). In a component repo:

- Name the component as its repo does. Don't add "PoT", "Datasance" or Datasance-only registries and API groups unless the repo is Datasance-only (potctl) or already takes them from its build flavour.
- The glossary still applies to the component's own names: Edgelet is never "Agent", the console is never "ECN Viewer".
