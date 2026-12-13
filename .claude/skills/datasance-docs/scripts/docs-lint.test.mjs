// Tests for docs-lint.mjs. Run: node --test .claude/skills/datasance-docs/scripts/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lint, lintManifest } from './docs-lint.mjs';

const rules = (f) => f.map((x) => x.rule);
const versions = { lines: new Set(['3.9', '1.1']) };

test('flags glossary names in prose', () => {
  const r = rules(lint('a.md', 'Open the ECN Viewer.\n\nThe ioFog Agent restarts.\n\nPotctl deploys it.\n'));
  assert.ok(r.includes('G2-ecn-viewer'));
  assert.ok(r.includes('G3-agent-for-edgelet'));
  assert.ok(r.includes('G5-potctl-case'));
});

test('ignores code blocks and inline code', () => {
  const r = rules(lint('a.md', 'Run `ECN Viewer` here.\n\n```bash\necho "ioFog Agent unlimited"\n```\n'));
  assert.ok(!r.includes('G2-ecn-viewer'));
  assert.ok(!r.includes('G3-agent-for-edgelet'));
});

test('flags roadmap wording and scale claims', () => {
  const r = rules(lint('a.md', 'GPU support is coming soon.\n\nPoT scales to millions of devices with unlimited scalability.\n'));
  assert.ok(r.includes('R1-roadmap'));
  assert.ok(r.includes('W2-scale-number'));
  assert.ok(r.includes('W1-unlimited'));
});

test('a config value of "unlimited" is not a scale claim', () => {
  assert.ok(!rules(lint('a.md', 'Set `0` for unlimited retries.\n')).includes('W1-unlimited'));
});

test('V1 flags current release lines only, in prose and code', () => {
  const text = 'Install Edgelet 1.1.3 now.\n\nUpgrade from v3.8.0 works.\n\nAdded in Edgelet 1.1.0.\n\n```yaml\nimage: edgelet:1.1.3\n```\n';
  const f = lint('a.md', text, { versions }).filter((x) => x.rule === 'V1-typed-version');
  assert.deepEqual(f.map((x) => x.line), [1, 8]);
  assert.equal(lint('docs/release-notes/x.md', text, { versions }).filter((x) => x.rule === 'V1-typed-version').length, 0);
});

test('disable-next-line and disable-file', () => {
  assert.equal(lint('a.md', '<!-- docs-lint-disable-next-line G2 -->\nThe ECN Viewer was renamed.\n').length, 0);
  const r = rules(lint('a.mdx', '{/* docs-lint-disable-file G6: page maps iofogctl to potctl */}\n\nUse iofogctl.\n'));
  assert.ok(!r.includes('G6-iofogctl'));
});

test('component scope: vendor names and MDX syntax', () => {
  const r = rules(lint('docs/x.md', '# Title\n\nPull from ghcr.io/datasance.\n\n:::note\nHi\n:::\n', { scope: 'component' }));
  assert.ok(r.includes('N1-vendor-name'));
  assert.ok(r.includes('C5-commonmark'));
  assert.ok(!rules(lint('docs/x.md', 'Datasance builds potctl.\n', { scope: 'component', vendorOk: true })).includes('N1-vendor-name'));
});

test('contract front matter', () => {
  const good = '---\ntitle: Install Edgelet\ndescription: Install Edgelet on a Linux host with install.sh, then upgrade it and roll back.\naudience: operator\n---\n\n# Install Edgelet\n\nText.\n';
  assert.equal(lint('x.md', good, { contract: true, scope: 'component' }).filter((x) => x.severity !== 'style').length, 0);
  const bad = '---\ntitle: X\ndescription: short\naudience: everyone\n---\n\nText.\n';
  const r = rules(lint('x.md', bad, { contract: true, scope: 'component' }));
  for (const id of ['C3-description', 'C4-audience', 'C6-one-h1']) assert.ok(r.includes(id), id);
});

test('manifest: missing files and clashing names', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-lint-'));
  fs.mkdirSync(path.join(dir, 'a'));
  fs.mkdirSync(path.join(dir, 'b'));
  const page = '---\ntitle: Page\ndescription: A page that exists only to test the manifest checks of docs-lint.\naudience: operator\n---\n\n# Page\n\nText.\n';
  fs.writeFileSync(path.join(dir, 'a', 'config.md'), page);
  fs.writeFileSync(path.join(dir, 'b', 'config.md'), page);
  fs.writeFileSync(path.join(dir, 'docs.yaml'), 'contract: 1\ncomponent: x\nindex: a/config.md\nsections:\n  - title: S\n    pages:\n      - a/config.md\n      - b/config.md\n      - a/gone.md\n');
  const r = rules(lintManifest(path.join(dir, 'docs.yaml'), { scope: 'component' }));
  assert.ok(r.includes('M4-missing'));
  assert.ok(r.includes('M6-duplicate-name'));
});
