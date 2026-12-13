---
name: datasance-docs-humanize
description: Review or rewrite Datasance docs pages, READMEs and release notes that read as AI-drafted, padded or generic, without changing facts, names, code, links or UI labels. Use when asked to humanize, tighten, de-AI or polish docs text, or when a page sounds robotic. Reports ranked findings or returns a clean rewrite with a short change list.
---

# datasance-docs-humanize

Make a docs page read like a skilled technical writer wrote it for one reader with one task. Adapted from GitBook's humanizer skill (MIT, see `../datasance-docs/SOURCE.md`). The Datasance rules in `datasance-docs` win wherever they differ.

Humanizing is editing, not disguising. The goal is clearer, more direct docs. It never trades accuracy for style.

## Ground rules

These override every style suggestion below.

- **Keep every fact.** Every claim, number, limit, default, version, condition, warning and exception stays. Don't strengthen or weaken a claim. If a sentence needs a missing fact, flag it as `TODO(verify)`.
- **Don't touch literal content.** Code blocks, inline code, commands, API names, keys, paths, URLs and link targets, UI labels, error messages, front matter values and quoted text stay exactly as written. Change link text only when it doesn't name its target.
- **Keep the names.** Use the glossary names exactly (`../datasance-docs/references/glossary.md`). Don't swap in synonyms for variety.
- **Keep useful structure.** Numbered steps, reference tables, parameter lists and navigation headings are not tells.
- **Edit only what you were asked to.**

## Target voice

- Lead with the answer, outcome or action. Background after.
- Second person, active voice, present tense. Imperative for steps.
- Plain, specific words: "use", not "leverage"; a number, not "blazing fast".
- State things once, at the confidence the code supports.
- Short sentences for actions and facts; longer only where a condition or a relationship needs it.

## Tells to look for

Signals, not proof. Fix the ones that cost the reader time or trust. `TELLS.md` has the full catalogue with examples.

| Tell | Looks like | Fix |
| --- | --- | --- |
| Promotional words | seamless, robust, powerful, leverage, unlock, empower, streamline, cutting-edge | The plain word or the fact, or delete |
| Ceremonial intro | "In this guide, we will explore...", "Welcome to...", "Let's dive in" | Start with what the page lets the reader do |
| Recap ending | "In conclusion...", "By following these steps, you have..." | Delete, or a real next step |
| Rule of three | "fast, reliable, and scalable" with one item of substance | Keep the items that carry information |
| Negative parallelism | "It's not just X, it's Y" | State Y |
| Em dashes | Any | Full stop, comma, colon or parentheses |
| Decoration | Bold everywhere, emoji, a heading every two sentences | Bold only UI labels and notice labels; merge thin sections |
| Hedging stacks | "may potentially", "it's important to note that" | State the condition, or commit |
| Vague attribution | "Many users find...", "Experts agree..." | Name the source, or drop it |
| Chat residue | "Certainly! Here's...", "I hope this helps", "Happy deploying!" | Delete |
| Significance inflation | "plays a crucial role", "a pivotal step" | Say what it does |
| Over-bulleted prose | Reasoning chopped into fragments | Connected sentences; lists for parallel items and steps |
| Time words | "new", "now", "currently", "soon" | Delete, or name the version |

## Workflow

1. Read the page and its neighbours to learn the page type and the reader.
2. Mode: **review** (report, change nothing) when asked to check or explain; **rewrite** when asked to fix or polish. If unclear, review first.
3. Mark every tell. Rank: tells that hide or distort facts, then tells that waste time, then cosmetic ones.
4. Run the linter on the result: `node .claude/skills/datasance-docs/scripts/docs-lint.mjs <file>`.
5. Run the self-check.

## Output

**Review**: findings, most important first. For each: the passage (quoted, with file and heading or line), the tell, why it costs the reader (one sentence), and a rewrite that keeps every fact. Group repeats with a count and two examples.

**Rewrite**: the clean text, then three to six bullets on the kinds of change and anything you couldn't fix without more information.

## Self-check

1. Every fact, number, condition, warning and exception is still there, and nothing new was added.
2. Code, commands, links, UI labels, keys and front matter are unchanged.
3. Names match the glossary.
4. Steps, tables and navigation headings are intact.
5. Each section opens with its answer or action.
6. No new tells crept in.
