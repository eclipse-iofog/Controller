# Component docs contract

How a component repo keeps its docs so that the docs site can import them without hand edits. Version 1, Phase 8 (decision D5: each component repo owns its reference; the docs repo owns the learning path).

The docs repo pulls each component repo in as a git submodule under `components/`. During Phase 8 the submodules on `develop` pin `develop` commits; at release they pin release tags (decisions D6 and R2). Section 9 says what the docs site does with the pages.

## 1. Layout

```
docs/
  docs.yaml            the manifest: which pages publish, in which order
  <section>/           one folder per area, for example edgelet/, cli/
    <page>.md
    images/            images for the pages in this folder
```

- Only pages listed in `docs/docs.yaml` publish. Everything else in `docs/` stays in the repo and on GitHub.
- Internal notes (audits, parity lists, design scratch, deadlock analyses) are never listed. Over time, move them to `docs/internal/` so readers of the repo can tell them apart.
- Generated pages (CLI reference, OpenAPI) stay generated. List them in the manifest like any other page and never edit them by hand.

## 2. The manifest: `docs/docs.yaml`

```yaml
contract: 1
component: edgelet            # repo name, lower case
title: Edgelet                # sidebar label of the component's reference section
index: edgelet/README.md      # the page served at /reference/edgelet/
sections:
  - title: Install and run    # sidebar group, sentence case
    pages:
      - edgelet/installation.md
      - edgelet/config.md
  - title: Runtime
    pages:
      - edgelet/container-engine.md
      - path: edgelet/edgelet-api-v1-openapi.yaml
        type: openapi         # rendered as an API page
```

- Paths are relative to `docs/`.
- Order in the file is the sidebar order. Pages don't set `sidebar_position`.
- `type` is `page` (the default) or `openapi`.
- A page's URL on the docs site is `/reference/<component>/<file name without .md>/`, whatever folder it sits in. The `index` page becomes `/reference/<component>/`; it can be the repo's own `README.md` (`../README.md`). This is the locked URL map rule (`scripts/website-url-map.yaml` in the docs repo), so file names must be unique within one manifest.
- Renaming a listed page changes its URL, so the docs repo needs a redirect in the same release (`scripts/url-migration-map.yaml`). Moving it to another folder does not.

## 3. Front matter

Every listed page starts with:

```yaml
---
title: Install Edgelet
description: Install Edgelet on a Linux host with install.sh, upgrade it in place and roll back to the previous release.
audience: operator
---
```

| Key | Rule |
| --- | --- |
| `title` | Sentence case. Names the task or the thing, for example "Install Edgelet", "Edgelet configuration reference". Not "Overview". |
| `description` | 50 to 160 characters. Says what the page covers and for whom. Derived from the page body, never marketing. |
| `audience` | One of `operator` (installs and runs the platform), `developer` (builds applications on it), `contributor` (works on the component itself). |

The page body starts with one `# ` heading that matches `title`. GitHub shows the front matter as a small table; that is expected.

## 4. Markdown

The docs site reads component pages as CommonMark (`.md`), not MDX. So the same file reads well on GitHub and on the site.

- No JSX, no `import`, no Docusaurus admonitions (`:::note`), no tabs.
- Notices are a blockquote that starts with a bold label: `> **Note:** ...`, `> **Caution:** ...`, `> **Warning:** ...`. At most one per section.
- Code blocks have a language: `bash`, `yaml`, `json`, `go`, `text` for output.
- Tables have a header row and no empty cells. Write "None" where there is nothing.
- Mermaid diagrams in a `mermaid` code block are fine. Every fact in a diagram is also in the text.
- Images: relative path into the folder's `images/`, alt text that states what the image shows, PNG or SVG, under 300 KB.

## 5. Links

- To another listed page: a relative link to the `.md` file, for example `[configuration](config.md#controller-settings)`. The import rewrites it to the page's site URL.
- To a file that isn't a listed page (source code, an unlisted note): a relative link. The import rewrites it to GitHub at the pinned commit.
- To the learning path or to another component: a full `https://docs.datasance.com/...` URL, without a version segment, so it always points at the current docs.
- Link text names the target. Never "here", "this page" or "below".
- Anchors come from headings. Changing a heading that other pages link to breaks those links; search for the anchor first.

## 6. Versions

Pages never type a release number in prose. During a release the number changes in one place, `src/config/versions.json` in the docs repo.

- In code blocks and inline code, use the variables. The docs site fills them in; GitHub shows them as written.

  ```bash
  curl -fsSL https://example.invalid/install.sh | sh -s -- --version {{EDGELET_VERSION}}
  ```

  | Variable | Value |
  | --- | --- |
  | `{{PLATFORM_TRAIN}}` | Platform release, for example the Controller and potctl train |
  | `{{EDGELET_VERSION}}` | Edgelet release |
  | `{{OPERATOR_CHART_VERSION}}` | Operator Helm chart release |

  A component that needs its own variable asks for it in the docs repo first. Don't invent one.
- In prose, say "the current release", or name the minor line ("v3.9") when the difference matters, and link to the support matrix for exact numbers.
- Exceptions: `CHANGELOG.md`, release notes, the support matrix, and "added in" or "removed in" notes for a specific behaviour, for example "Added in Edgelet 1.1.0".

## 7. Vendor-neutral reference

Component repos send their changes upstream to eclipse-iofog through normal pull requests (decision C2). Their pages therefore describe the component, not the Datasance distribution.

- Name the component as the repo does (Edgelet, Controller, Router, Operator).
- Don't add Datasance-only names (PoT, `ghcr.io/datasance`, `datasance.com/v3`) to a component page unless the repo is Datasance-only, as potctl is, or the repo already takes that string from its build flavour.
- Distribution-specific steps (registry, CLI name, support) live on the docs site, in the learning path.
- `.claude/` and `CLAUDE.md` stay in the Datasance repos and are left out of upstream pull requests (decision R4).

## 8. Checks

Before a pull request that touches a listed page, run from the component repo root:

```bash
node .claude/skills/datasance-docs/scripts/docs-lint.mjs --scope component --manifest docs/docs.yaml
```

The docs repo runs the same check, plus the site build and its link check, when it bumps the submodule.

## 9. How the docs site imports pages

`scripts/components/import-components.js` in the docs repo runs before every build and start (`npm run import:components`). For each submodule it:

- reads `docs/docs.yaml`, or `components/overrides/<repo>/docs.yaml` in the docs repo while the component has none yet;
- writes the listed pages to `docs/reference/<component>/` (generated, not committed), one folder per section;
- reads them as CommonMark (it adds `mdx: {format: md}` to the front matter);
- rewrites links: listed pages to their site URL, the OpenAPI spec to `/api/<component>`, any other repo file to GitHub at the pinned commit;
- copies images and points the "Edit this page" link at the component repo's `develop` branch;
- fills a missing title or description from the page's H1 and first paragraph and reports it as a contract gap. `--strict` fails on any gap (used at launch, D8.5).

The OpenAPI page is rendered from the spec in the submodule, not from a copy.
