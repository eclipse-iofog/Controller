---
name: datasance-docs-release-notes
description: Draft or review a component CHANGELOG.md entry or the docs site's release notes for a PoT platform train, from merged pull requests, commits, tags and diffs. Use when asked to write release notes, a changelog entry, an upgrade note or a summary of what changed between two tags. Keeps only user-visible changes, puts breaking changes first with migration steps, and never invents behaviour.
---

# datasance-docs-release-notes

Release notes tell an operator or developer what changed, why it matters to them and what to do before upgrading. Adapted from GitBook's release-notes-writer (MIT) and wondelai technical-documentation (MIT); see `../datasance-docs/SOURCE.md`. The Datasance rules in `datasance-docs` apply.

Every entry traces to a source: a commit, a pull request or a diff. If the user impact isn't clear from the sources, flag it. Don't guess.

## Where notes live

| Notes | File | Format |
| --- | --- | --- |
| One component | `CHANGELOG.md` in the component repo | Keep a Changelog. Match the file as it is: version headings, `Added`, `Changed`, `Deprecated`, `Removed`, `Fixed`, `Security`. |
| A platform train | `docs/release-notes/` in the docs repo | One page per minor train (for example "Upgrading to v3.9") plus "What's new". Lists the component versions and links each to its CHANGELOG. |

Component CHANGELOG entries stay vendor-neutral (decision C2). Release notes are the one place where typed version numbers belong.

## Gather the changes

Confirm the range first: two tags, for example `v1.1.3..v1.1.4`. Then collect:

- Commits: `git log v1.1.3..v1.1.4 --no-merges --pretty=format:'%h %s'`
- Pull requests in the range: `gh api repos/Datasance/<repo>/compare/v1.1.3...v1.1.4`, then each PR's body and labels.
- The diff, when a title is vague ("fix bug", "update handler").
- During Phase 8, rc tags count as released (decision D2). Notes for an rc carry the rc version until the final tag.

## Keep, drop, merge

Keep a change only if a user can see it, use it or must react to it:

- Keep: behaviour, API, CLI, config, defaults, supported platforms, security fixes, dependency updates that change supported versions or fix a published advisory (name the advisory ID).
- Drop: refactors, tests, CI, build tooling, code style, internal tools, reverted changes, fixes for bugs that never shipped.
- Merge several PRs that make up one change into one entry.
- When unsure, list the change separately for the maintainer to decide.

## Write each entry

- One change per entry, one to three sentences.
- Lead with what the user sees: "Image pulls that fail keep the running workload up", not "Refactored pull handler".
- Fixes describe the symptom the user saw, then the new behaviour.
- Keep API names, keys, flags and CLI commands exactly as written, in code font.
- Give numbers, limits, versions and platform scope where they apply.
- No hype, no "We're excited", no emoji, no em dashes. Past tense for what changed, present tense for how it behaves now. Follow the tense the file already uses.
- Don't claim faster, safer or easier unless a source measures it.

## Breaking changes

Put them first, under their own heading on the site and as the first entries of `Changed` or `Removed` in a CHANGELOG. Each one says:

1. What changed and who is affected.
2. Why, in one sentence, if the source says.
3. What to do: steps or a before-and-after snippet.
4. From which version it applies, and how long the old behaviour keeps working.

Removed options, renamed fields or keys, changed defaults, new required permissions, a new minimum version (Go, Kubernetes, kernel) and dropped platforms are breaking even when nobody labelled them so.

## Link to docs

On the docs site, link each new or changed behaviour to its reference entry or guide. If there is none yet, list it as a docs gap in your answer. Don't link to a pull request instead.

## Deliver

Return the notes ready to paste. Then list:

- changes left out as internal, so the maintainer can confirm;
- entries whose user impact you couldn't confirm;
- breaking changes without a migration step, and changes without a docs page.
