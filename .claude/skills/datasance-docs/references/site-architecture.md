# Site architecture

Where a page and a fact belong on docs.datasance.com. Adapted from Matt Pocock's perfect-docs skill (MIT, see `SOURCE.md`) for a platform with several components.

## Sections and owners

| Section | Path | Owns | Lives in |
| --- | --- | --- | --- |
| Get started | `/get-started/` | The shortest path from nothing to a first working app, one per way of running PoT (local, Kubernetes, remote hosts) | Docs repo |
| Learn | `/learn/` | What each concept is, why it exists, in learning order | Docs repo |
| Guides | `/guides/` (and task pages inside Learn today) | One task each, titled the way an engineer searches for it | Docs repo |
| Tutorials | `/tutorials/` | One end-to-end build, run once per release | Docs repo |
| Reference | `/reference/<component>/`, `/reference/cli/potctl/` | What each command, API, config key and resource does | Component repos (submodules); CLI and API pages are generated |
| Release notes, support matrix | `/release-notes/` | What changed per release, and which component versions a docs version covers | Docs repo |

## One home per fact

A fact lives in exactly one place. Every other page that needs it links there, with at most a one-line gloss.

- What a config key does: the component's reference page.
- Why the concept exists and how it fits: Learn.
- The steps to use it for a task: a guide.
- Version numbers: `src/config/versions.json` and the support matrix.

Before you write a fact, search the docs repo and the component's `docs/` for it. If it already has a home, link to it. If two pages disagree, report it and fix the home.

## Learn: order and arc

- Map the concepts and what each needs first. Order sections so a concept's home comes before its first use. A mention before the home is a forward mention; keep it to a name and a link.
- Go broad first, then deep. Teach early the concept that unlocks the most (for PoT: the Controller, Edgelet nodes and the application/microservice model).
- Each section runs the same arc: the reader's problem, the concept that solves it, a short example, and what it unlocks next.
- Only the first Learn page may say why PoT is worth using. Every other page states what is true.

## Guides and Get started

A guide has this shape:

1. The end result, in one or two lines.
2. What it assumes: links to the Learn sections and to the prerequisites.
3. Numbered steps, each an action with its command or YAML.
4. A check that it worked.
5. Next steps: links, not a recap.

A guide teaches no concept. Every concept links to its Learn home, and every command, resource or key to its reference entry. Get started pages are guides that assume nothing.

## Reference

- Each command, API operation, YAML kind, config key or environment variable has exactly one entry, with a stable anchor named after it.
- An entry gives what it does, its parameters or fields with type and default, what it returns or produces, its errors, and one short example.
- Every entry links to at least one Learn page for the concept behind it.
- Reference describes. Teaching goes in Learn, behind a link.
- Generated reference (potctl, OpenAPI) is fixed at its source: the CLI help or the spec in the component repo. Never hand-edit the generated page.

## Links and URLs

- Every internal link and anchor resolves; the build fails on broken internal links.
- In learning-path pages, every mention of a command, resource or config key links to its reference entry, every time it is the subject of a sentence.
- A page that moves keeps its old URL as a redirect (`scripts/url-migration-map.yaml`). Redirects stay for good.
- Pages that datasance.com links to are listed in `scripts/website-url-map.yaml`. Don't move or remove one without updating the map.
- The site links to unversioned paths for the current docs. Only the archive uses versioned paths.
