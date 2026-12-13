# Sources and licences

The Datasance docs skill pack (decision D12, Phase 8 step D8.2) adapts the skills below and adds Datasance's own rules. Adaptations are rewritten for Datasance and are not verbatim copies, except `datasance-docs-humanize/TELLS.md`, which is close to the original.

| Pack file | Adapted from | Source commit | Licence |
| --- | --- | --- | --- |
| `datasance-docs/references/site-architecture.md`, parts of `audit-checklist.md` | [mattpocock/skills, perfect-docs](https://github.com/mattpocock/skills/tree/main/skills/in-progress/perfect-docs) | `8497ce4` | MIT, Matt Pocock |
| `datasance-docs/references/style.md`, `page-types.md`, parts of `audit-checklist.md`, parts of `datasance-docs-release-notes` | [wondelai/skills, technical-documentation](https://github.com/wondelai/skills/tree/main/technical-documentation) | `436074a` | MIT, Wondel.ai sp. z o.o. That skill adapts Google's [developer documentation style guide](https://developers.google.com/style) and Technical Writing courses under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); not endorsed by Google. |
| `datasance-docs-humanize` (with `TELLS.md`) | [GitbookIO/docs-skills, humanizer](https://github.com/GitbookIO/docs-skills/tree/main/skills/humanizer) | `23a86ec` | MIT, GitBook. Its tells draw on Wikipedia's "Signs of AI writing" editor guide. |
| `datasance-docs-ai-readiness` | [GitbookIO/docs-skills, ai-readiness](https://github.com/GitbookIO/docs-skills/tree/main/skills/ai-readiness) | `23a86ec` | MIT, GitBook |
| `datasance-docs-prereq-check` | [GitbookIO/docs-skills, prerequisite-gap-checker](https://github.com/GitbookIO/docs-skills/tree/main/skills/prerequisite-gap-checker) | `23a86ec` | MIT, GitBook |
| `datasance-docs-release-notes` | [GitbookIO/docs-skills, release-notes-writer](https://github.com/GitbookIO/docs-skills/tree/main/skills/release-notes-writer) | `23a86ec` | MIT, GitBook |
| `datasance-docs-seo` | [GitbookIO/docs-skills, seo-aeo-documentation](https://github.com/GitbookIO/docs-skills/tree/main/skills/seo-aeo-documentation) | `23a86ec` | MIT, GitBook |

Datasance's own parts: `SKILL.md`, `references/contract.md`, `references/glossary.md` (from Datasance company-knowledge `core/glossary.md`), `references/release-status.md`, and `scripts/docs-lint.mjs` (built on the datasance.com voice linter).

The OpenClaw changelog skill was reviewed for its approach only (generate from git history, then edit). No text was taken from it.

## Licence texts

### GitBook, docs-skills

```text
MIT License

Copyright (c) 2026 GitBook

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### wondelai, skills

```text
MIT License

Copyright (c) 2025 Wondel.ai sp. z o.o.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Matt Pocock, skills

```text
MIT License

Copyright (c) 2026 Matt Pocock

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
