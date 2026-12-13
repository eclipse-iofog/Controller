# Release status

The docs describe released behaviour only. This file says what counts as released and how to say which version has a feature.

## What counts as released

- A feature is released when a release tag of its component contains it.
- During Phase 8, an rc tag counts as released (decision D2). The rc becomes the final release before the docs and the website ship, so its features and fixes go into the docs now.
- A branch, an open pull request, a feature flag that is off by default, or a design document is not a release. Don't document it.

## How to check

1. Find the latest tag of the component: `git tag --sort=-v:refname | head` in the component repo, or its GitHub releases page.
2. Check that the code you document is in that tag: `git merge-base --is-ancestor <commit> <tag>`, or read the file at the tag.
3. Check `CHANGELOG.md` for the version that added or changed the behaviour.
4. On the docs site, the versions the docs cover are in `src/config/versions.json` and the support matrix.

If the code on `develop` differs from the latest tag, document the tag and mention the difference in your answer. Ask the maintainer when you can't tell.

## How to write it

- Never "coming soon", "planned", "on the roadmap", "will support", "in a future release" or "currently not supported, but". If something doesn't exist, leave it out, or state the limit as a plain fact that the code confirms, in the present tense.
- Early products carry their version: "the ONNX inference server (v0.1.0)".
- "Added in" notes are fine for behaviour that changed within a minor line: "Added in Edgelet 1.1.0."
- Deprecated behaviour names its replacement and, if known, the release that removes it.
- No time words: "new", "now", "currently", "recently", "latest" in prose. They age the day the page ships.

## Things the linter flags

`docs-lint.mjs` flags roadmap wording (`R1`) and typed version numbers in prose (`V1`). It can't tell whether a feature is in a tag. That check is yours.
