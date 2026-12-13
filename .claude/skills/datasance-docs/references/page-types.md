# Page types

Every page serves one reader with one task. Pick the type before you write. If a page mixes types, split it and link the parts. Skeletons adapted from wondelai technical-documentation (MIT) and Google's developer documentation style guide (CC BY 4.0), see `SOURCE.md`.

| Type | Reader wants to | Title pattern | Example |
| --- | --- | --- | --- |
| Tutorial | Learn by building one thing end to end | "Build ..." | "Build a wafer defect detector with Edge AI" |
| How-to guide | Get one task done | Imperative verb | "Deploy a microservice to an Edgelet node" |
| Concept | Understand how something works and why | Noun phrase | "How Edgelet reconciles workloads" |
| Reference | Look up a fact | The thing's name | "Edgelet configuration reference" |
| Release note | Know what changed before upgrading | Version and date | "v3.9.5, 2026-12-20" |

## Tutorial and how-to guide

```markdown
# <Imperative title>

<One or two sentences: what the reader has at the end, and who the page is for.>

## Before you begin

- <Each prerequisite, with a link to where it is set up.>
- <Versions the page needs, as variables or a link to the support matrix.>

## <Step group, imperative>

1. <One action.> <Where to do it, if it isn't obvious.>

   ```bash
   <command>
   ```

   <What the reader sees, if it matters.>

## Check that it works

<A command and the output that shows success.>

## Next steps

- <Link to the next task or concept.>
```

Rules:

- One action per step. A single step is a bullet, not "1.".
- Condition before instruction: "To keep the volume, add `--keep-volumes`."
- Show the shortest path. Alternatives go to their own guide.
- Placeholders are `ALL_CAPS_WITH_UNDERSCORES`, explained right after the block: "Replace `CONTROLLER_URL` with ...".
- Commands are runnable as written, apart from placeholders. Output goes in its own `text` block.
- A tutorial is run end to end once per release (Phase 8 pass criteria, D8.4).

## Concept

```markdown
# <Noun phrase>

<Two sentences: what it is and why the reader cares.>

## <The problem it solves>
## <How it works>        (a diagram plus the same facts in text)
## <What it affects / limits>
## Related
```

No steps. Link to the guides that use the concept and the reference entries it names.

## Reference

```markdown
# <Thing> reference

<One sentence: what this reference covers.>

## <entry-name>

<What it does, one sentence starting with a verb: "Sets", "Returns", "Creates".>

| Field | Type | Default | Description |
| --- | --- | --- | --- |

<Short example.>

See <Learn page> for how it fits.
```

- Every public command, flag, key, field and API operation has an entry. A missing entry reads as "not supported".
- Booleans: "If `true`, ... If `false`, ...". Defaults always stated; "None" when there is none.
- A deprecated entry names its replacement in its first sentence.

## Release note

Use the `datasance-docs-release-notes` skill.
