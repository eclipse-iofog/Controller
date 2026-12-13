---
name: datasance-docs
description: Write, edit, review or audit Datasance PoT documentation, in the docs repo (docs.datasance.com) or in a component repo's docs/ folder (Edgelet, Controller, potctl and the others). Use for any change to a docs page, README section, reference page, guide, tutorial or release note, before the page goes into a pull request. Covers names, release status, version variables, the component docs contract, page types and style, and runs the docs linter.
---

# datasance-docs

The house rules for Datasance documentation. Start here for any docs work, then use the narrower skills it points to.

The pack lives in the docs repo (`Datasance/docs.datasance.com`, `.claude/skills/`) and is copied into each component repo by `scripts/skills/sync-docs-skills.sh`. Change it in the docs repo only. A copy in a component repo is overwritten at the next sync.

## Where am I?

Work out the scope first. The rules differ.

| Scope | How to tell | What it owns |
| --- | --- | --- |
| `site` | Repo is `docs.datasance.com` | The learning path: Get started, Learn, Guides, Tutorials, release notes, support matrix. Datasance names are fine. |
| `component` | Any other Datasance repo with a `docs/` folder | Reference for that one component. Pages reach eclipse-iofog through normal upstream pull requests, so they stay vendor-neutral. |

## Rules that always apply

1. **Facts come from code or the maintainer.** Check every command, flag, key, default, path and behaviour against the source in the repo you are in. If you can't confirm a fact, write `TODO(verify): ...` and say so in your answer. Never invent a flag or a default.
2. **Released behaviour only.** Document what a released tag does. During Phase 8, rc tags count as released (decision D2). Don't document planned or in-progress work, don't pre-announce, and don't write "coming soon", "will support" or "on the roadmap". See `references/release-status.md`.
3. **No typed version numbers.** Pages use version variables in code, and never a patch number in prose. Release notes and the support matrix are the exceptions. See `references/contract.md`, section "Versions".
4. **Names.** Use the glossary in `references/glossary.md`. The ones people get wrong: PoT (never expanded), Edgelet (never "Agent"), potctl (lower case), EdgeOps Console (never "ECN Viewer"), Eclipse ioFog (in full at first mention).
5. **Scale.** Never "unlimited", "limitless" or a number of nodes, devices or sites. Where scale must be described: "a horizontally scalable control plane with no built-in node limit".
6. **One home per fact.** A fact lives on one page. Other pages link to it. See `references/site-architecture.md`.
7. **Plain, short, specific.** Second person, active voice, present tense. Short sentences. No hype, no filler, no emoji, no exclamation marks, no em dashes. See `references/style.md`.
8. **Component pages follow the contract.** Front matter, CommonMark only, listed in `docs/docs.yaml`, links that survive the import. See `references/contract.md`.
9. **`.claude/` and `CLAUDE.md` never go upstream.** Leave them out of every pull request to eclipse-iofog (decision R4).

## Workflow

1. **Intake.** Name the scope, the page type (tutorial, how-to guide, concept, reference, release note) and the reader. Page types are in `references/page-types.md`.
2. **Read the source.** For reference, read the code, the CLI help or the OpenAPI spec. For a guide or tutorial, run it or read every command it uses.
3. **Write or edit** to the page type's shape and `references/style.md`.
4. **Lint.** Run the linter on every changed page and fix every `must` and `should` finding:

   ```bash
   node .claude/skills/datasance-docs/scripts/docs-lint.mjs --scope site docs/path/page.mdx
   node .claude/skills/datasance-docs/scripts/docs-lint.mjs --scope component --manifest docs/docs.yaml
   ```

   `--manifest` checks the manifest and every page it lists. `--json` gives machine output. Exit code 1 means a `must` or `should` finding. V1 (typed release numbers) reads the current release lines from `src/config/versions.json` in the docs repo, or from the `versions.json` copy the sync puts next to this skill.

   A finding that is wrong for one line can be silenced with `<!-- docs-lint-disable-next-line RULE_ID -->` (in MDX: `{/* ... */}`) on the line before. Where a whole page legitimately uses a name, such as iofogctl on the Eclipse ioFog users page, use `docs-lint-disable-file RULE_ID: reason`. Never silence a rule just to get green. The linter's own tests: `node --test .claude/skills/datasance-docs/scripts/docs-lint.test.mjs`.
5. **Judgement pass.** Read the page for what the linter can't judge. Use the narrower skills:
   - `datasance-docs-humanize`: AI-sounding or padded prose.
   - `datasance-docs-ai-readiness`: how the page chunks for search, `llms.txt` and assistants.
   - `datasance-docs-prereq-check` (site scope): missing prerequisites in Get started and Tutorials.
   - `datasance-docs-release-notes`: release notes and CHANGELOG entries.
   - `datasance-docs-seo` (site scope): titles, descriptions and search intent.
6. **Report.** Say what you changed, what you could not verify (`TODO(verify)`), and anything in the repo that contradicts these rules. Don't pick a side quietly.

For a full audit of a page or a section, use `references/audit-checklist.md`.

## Reference files

| File | Read it when |
| --- | --- |
| `references/contract.md` | Writing or moving a page in a component repo, or importing one into the docs site |
| `references/glossary.md` | Naming any product, component or concept |
| `references/release-status.md` | Describing what a feature does, or which version has it |
| `references/site-architecture.md` | Deciding where a page or a fact belongs, moving a page, adding links |
| `references/page-types.md` | Starting a new page or restructuring one |
| `references/style.md` | Writing or editing any sentence |
| `references/audit-checklist.md` | Auditing a page or a section |

## Sources

This pack adapts MIT-licensed skills from GitBook, wondelai and Matt Pocock, plus Datasance's own rules. `SOURCE.md` lists every source, its commit and its licence.
