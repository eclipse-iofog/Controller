# Audit checklist

Use it to audit a page or a section. Adapted from wondelai technical-documentation (MIT), GitBook ai-readiness (MIT) and perfect-docs (MIT); see `SOURCE.md`. Run the linter first; this list covers what it can't judge.

## Severity

- **Blocking**: wrong or unverifiable facts, a procedure that can't be completed, unreleased behaviour described as available, a fact only in an image. The page doesn't ship until these are fixed.
- **High**: wrong page type or mixed types, missing reference entries, missing prerequisites, broken contract (front matter, manifest, MDX in a component page), a fact with two homes.
- **Medium**: voice, headings, notices, intro sentences, link text, chunking.
- **Low**: word list, punctuation, number format.

## Checks

| ID | Check | Severity |
| --- | --- | --- |
| F1 | Every command, flag, key, default, path and behaviour matches the code at the released tag | Blocking |
| F2 | Nothing planned, in progress or unreleased is described as available | Blocking |
| F3 | Every procedure can be followed start to finish on a clean setup | Blocking |
| F4 | No fact exists only in an image or a diagram | Blocking |
| S1 | One page type per page, matching the reader's task | High |
| S2 | The first paragraph says what the page covers and for whom (two sentences or fewer) | High |
| S3 | Each fact has one home; other pages link to it | High |
| S4 | Prerequisites stated before the first step that needs them (run `datasance-docs-prereq-check` on Get started and Tutorials) | High |
| S5 | Component page: front matter complete, listed in `docs.yaml`, CommonMark only | High |
| S6 | Reference covers every public command, flag, key and operation | High |
| M1 | Headings: sentence case, specific out of context, imperatives for tasks, nouns for concepts, no empty sections | Medium |
| M2 | Steps: numbered, one imperative action each, condition first, with a check at the end | Medium |
| M3 | Code blocks: language set, intro sentence, `ALL_CAPS` placeholders explained, output separate | Medium |
| M4 | Second person, active voice, present tense, no time words | Medium |
| M5 | Link text names the target; cross-references say "see"; anchors resolve | Medium |
| M6 | Sections of roughly 40 to 300 words; paragraphs don't open with "It" or "This" | Medium |
| M7 | At most one notice per section | Medium |
| L1 | Word list, glossary names, no em dashes, no hype | Low |
| L2 | Numbers, units, dates and spelling consistent | Low |

## Report format

```
# Docs audit: <page or section>
Shippable: yes | no (blocking findings below)
Page type / reader: <type> for <audience>
Linter: <n must, n should, n style>

| # | Where (heading, line) | Check | Before | After | Severity |

Not verified: <TODO(verify) items>
Contradictions found: <anything that conflicts with code, another page or company rules>
```

Order findings Blocking, High, Medium, Low. Group repeats of one finding with a count and two examples. Don't change facts while fixing style; mark gaps `TODO(verify)`.
