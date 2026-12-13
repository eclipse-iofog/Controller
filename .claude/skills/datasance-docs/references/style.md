# Style

How Datasance docs read. Adapted from wondelai technical-documentation (MIT), which adapts Google's developer documentation style guide (CC BY 4.0), and from Datasance's voice rules. See `SOURCE.md`.

Precedence: Datasance rules (this pack) first, then Google's developer documentation style guide, then the Microsoft Writing Style Guide.

## Voice

- Write to "you". Use the imperative for steps: "Run `potctl deploy`."
- Active voice. Name who acts: "The Controller sends ...", not "... is sent". Passive only when the actor doesn't matter.
- Present tense. "Edgelet restarts the container", not "will restart".
- Software doesn't want, think or see. "Edgelet detects", not "Edgelet sees".
- Plain business English. Short sentences, one idea each. Aim for under 20 words; never over 30.
- State things at the confidence the code supports. No hedging stacks ("may potentially").
- Contractions are fine: "isn't", "don't".

## Words

| Avoid | Use |
| --- | --- |
| utilize, leverage | use |
| via | through, by using, with |
| allows you to, enables you to | lets you |
| in order to | to |
| once (meaning after) | after |
| e.g., i.e., etc. | for example, that is, (finish the list) |
| log in (verb) | sign in |
| please, simply, just, easily, obviously | (delete) |
| seamless, powerful, robust, cutting-edge, unlock, empower, effortless | say what it does |
| currently, now, new, soon, latest (in prose) | (delete, or state the version where it matters) |
| click here, this link, see below | name the target |

"can" is ability, "may" is permission, "might" is possibility.

## Punctuation and format

- No em dashes. Use a full stop, a comma, a colon or parentheses.
- No exclamation marks. No emoji.
- Serial comma in lists of three or more.
- Headings in sentence case. Task headings are imperatives ("Install Edgelet"); concept headings are noun phrases ("Workload placement"). No "-ing" headings, no headings ending in punctuation.
- A list has an introductory sentence. Items share one grammatical form. Numbered only when order matters.
- Bold only for UI labels and the label of a notice. Not for emphasis in prose.
- Code font for commands, flags, file names, paths, keys, values, API routes and resource kinds. Not for product names.
- Numbers: digits for 10 and above and for all measurements ("5 MB", "3 nodes"). Units with a space. Dates as ISO (2026-12-13) or "13 December 2026".
- Spelling: keep the spelling a page already uses. Don't mix American and British in one page.

## Structure

- The first paragraph says what the page covers and who it is for, in two sentences or fewer.
- Lead each section with its point. Background after.
- Cross-references say "see" and name the page. Never "above" or "below".
- Images need alt text that says what the image shows. A fact that is only in an image is missing.
- Notices: Note (useful, optional), Caution (proceed carefully), Warning (data loss, downtime, security). At most one per section.

## Before and after

- "Please note that the new page will simply be shown once the user has logged in." → "After you sign in, the page opens."
- "PoT seamlessly empowers you to leverage edge AI at massive scale." → "PoT deploys AI inference containers to Edgelet nodes from one Controller."
- "Run the command below with your token: `potctl ... --token <token>`" → "To connect, run the following command:" (block with `TOKEN`) "Replace `TOKEN` with ..."
