---
name: datasance-docs-ai-readiness
description: Check or fix Datasance docs pages so search, llms.txt, assistants and retrieval systems can chunk, retrieve and quote them accurately. Use when asked whether pages are AI-ready or LLM-ready, how a page will chunk, or to audit pages for the knowledge base. Runs checks A-1 to A-10 and reports pass or fail per page with the failing line.
---

# datasance-docs-ai-readiness

The docs site is the knowledge base for readers and for AI assistants (decisions C1 and D10: `llms.txt`, `llms-full.txt` and a Markdown copy of every page). Assistants read chunks of a page, not the whole page. A page is AI-ready when each chunk stands on its own, the page says what it covers in its first lines, and the facts are plain, quotable text.

Adapted from GitBook's ai-readiness skill (MIT, see `../datasance-docs/SOURCE.md`).

## Checks

Run each check on every page you are given. Report pass or fail, with the failing line.

| ID | Check | Why |
| --- | --- | --- |
| A-1 | Front matter `description` of 50 to 160 characters that says what the page covers. The linter checks length (`C3`). | Search results and retrieval use it as the page summary. |
| A-2 | The first paragraph after the title says what the page is and who it is for, in two sentences or fewer. | The opening chunk is retrieved most often. |
| A-3 | Every heading is specific out of context. "Overview", "Details" or "Configuration" alone fail; "Edgelet configuration keys" passes. | Headings become chunk titles. |
| A-4 | No heading is followed directly by another heading. | Empty sections become empty chunks. |
| A-5 | Each section is roughly 40 to 300 words. | Short sections lose context; long ones split mid-thought. |
| A-6 | Tables have a header row and no empty cells. An empty cell says "None". | Assistants read tables row by row and drop rows with gaps. |
| A-7 | Technical values (keys, paths, limits, defaults, ports) appear as text, not only in an image or a diagram. | Images are invisible to retrieval. |
| A-8 | No paragraph starts with a bare "It", "This", "They" or "These". Name the subject. | A chunk that starts with "This" has no subject once cut. |
| A-9 | Link text names the target. "here", "below", "this page" fail. The linter checks this (`L1`). | Assistants can't follow "below". |
| A-10 | The page is in the sidebar (`sidebars.ts` in the docs repo, or listed in `docs/docs.yaml` in a component repo) and not unlisted. | Unlisted pages are left out of the published index and `llms.txt`. |

## Report

One table per page: ID, pass or fail, failing line. Then the fixes in order of impact: A-1 and A-2, then A-3 and A-8, then the rest.

If asked to fix, change only the failing items. Don't rewrite the voice, don't add marketing language, and don't invent facts to fill a description; derive it from the page body.
