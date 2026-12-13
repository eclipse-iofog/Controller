#!/usr/bin/env node
// docs-lint: the mechanical part of the Datasance docs rules (skill datasance-docs).
// Flags glossary names, roadmap wording, typed versions, hype, scale wording,
// punctuation, the component docs contract (front matter, CommonMark only,
// manifest) and vendor names in component pages. It can't judge facts, page
// type or release status; SKILL.md and the audit checklist cover those.
//
// No dependencies: runs in any repo with Node 18 or later.
//
// Usage:
//   node docs-lint.mjs [--scope site|component] [--vendor-ok] [--json]
//                      [--min must|should|style] [--manifest docs/docs.yaml] [--versions file] [file|dir|-] ...
//   --scope       site (docs.datasance.com, default) or component (vendor-neutral repo pages)
//   --vendor-ok   component repo that is Datasance-only (potctl): skip the vendor-name rule
//   --manifest    check docs/docs.yaml and lint every page it lists with the contract rules
//   --versions    versions.json to read the current release lines from. Default: src/config/versions.json
//                 (docs repo), else the copy the sync script puts next to this skill. V1 is off without one.
// Silence one line: <!-- docs-lint-disable-next-line RULE[,RULE] --> (or {/* ... */} in MDX).
// Silence a rule for a whole file, with a reason after it:
//   <!-- docs-lint-disable-file RULE: reason -->
// Exit code: 1 if any must or should finding, 2 on usage errors, else 0.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const AUDIENCES = ['operator', 'developer', 'contributor'];
const VERSION_EXEMPT = /(^|\/)(CHANGELOG|RELEASE[_-]NOTES)[^/]*\.mdx?$|(^|\/)release-notes\/|support-matrix/i;

// --- Prose rules -------------------------------------------------------------
// id, severity, pattern (global), message, fix. scope: 'site' | 'component' (default both).
// test(match, text, ctx) may veto a match.
const RULES = [
  { id: 'G1-pot-expansion', severity: 'must',
    pattern: /\bPlatform\s+of\s+(Every\s?thing|Things)\b|\bPoT\s+stands\s+for\b/gi,
    message: 'PoT is a name only.', fix: 'Write "PoT".' },
  { id: 'G2-ecn-viewer', severity: 'must', pattern: /\bECN[\s-]?Viewer\b/gi,
    message: 'Old console name.', fix: 'Write "EdgeOps Console".' },
  { id: 'G3-agent-for-edgelet', severity: 'must',
    pattern: /\b(PoT|ioFog|Edge|Datasance)[\s-]Agents?\b/g,
    message: '"Agent" is the legacy name. The node agent and runtime is Edgelet.',
    fix: 'Write "Edgelet". In a migration or legacy page, silence the line with a reason.' },
  { id: 'G3b-field-agent', severity: 'should', pattern: /\bField[\s-]Agents?\b/g,
    message: '"Field Agent" may name the Controller-client module inside Edgelet in diagrams only, never Edgelet itself.',
    fix: 'In prose, write "the Controller client in Edgelet" or name the module as code (`fieldagent`).' },
  { id: 'G4-agent-api', severity: 'should', pattern: /\bAgent\s+API\b/g,
    message: 'In prose the Controller\'s API for nodes is the "node API".',
    fix: 'Write "node API", and the route as code (`/api/v3/agent`).' },
  { id: 'G5-potctl-case', severity: 'must', pattern: /\bpotctl\b/gi, test: (m) => m !== 'potctl',
    message: 'The CLI is written in lower case.', fix: 'Write "potctl".' },
  { id: 'G6-iofogctl', severity: 'should', scope: 'site', pattern: /\biofogctl\b/gi,
    message: 'iofogctl is the upstream CLI.',
    fix: 'Write "potctl". On the Eclipse ioFog users page, disable the rule for the file with a reason.' },
  { id: 'G7-open-core', severity: 'must', pattern: /\bopen[\s-]core\b|\bfully\s+open[\s-]source\b/gi,
    message: 'Misstates the business model.', fix: 'Write "enterprise open source", or leave it out.' },
  { id: 'G8-edge-ai-catalogs', severity: 'should', pattern: /\bEdge\s+AI\s+catalogs?\b/gi,
    message: 'The catalogs are core platform functions.', fix: 'Write "AI Model Catalog" or "AI Knowledge Catalog".' },
  { id: 'G9-nats-case', severity: 'should', pattern: /\bNATs\b|\bNats\b/g,
    message: 'The name is NATS.', fix: 'Write "NATS".' },
  { id: 'G10-edgelet-kube', severity: 'should', pattern: /\bedgelet-kube\b/gi,
    message: 'In prose the distribution is "Edgelet Kube".', fix: 'Write "Edgelet Kube", or the binary name as code.' },
  { id: 'G11-unnamed-console', severity: 'should', scope: 'site',
    pattern: /\b(graphical|web)\s+(console|UI)\b/gi, test: (m, t) => !/EdgeOps Console/.test(t),
    message: 'The console has a name.', fix: 'Write "EdgeOps Console".' },
  { id: 'R1-roadmap', severity: 'must',
    pattern: /\bcoming\s+soon\b|\bon\s+(the|our)\s+roadmap\b|\bin\s+(a|an)\s+(future|later|upcoming|next)\s+release\b|\bwill\s+(soon\s+)?(be\s+)?(supported|available|added|support)\b|\bplanned\s+for\s+(v?\d|the\s+next|a\s+future)/gi,
    message: 'Docs describe released behaviour only.', fix: 'Remove it, or state the current limit as a fact.' },
  { id: 'R2-time-word', severity: 'style',
    pattern: /\b(currently|recently|nowadays|at\s+the\s+moment|as\s+of\s+now|brand[\s-]new)\b/gi,
    message: 'Time words age the page.', fix: 'Delete, or name the version.' },
  { id: 'W1-unlimited', severity: 'must',
    pattern: /\b(unlimited|limitless|infinite)\s+(scal\w*|growth|number\s+of\s+\w+|nodes|devices|sites|clusters|edge\s+\w+)\b|\bscal\w*\s+(without\s+limits?|infinitely|limitlessly|to\s+infinity)\b/gi,
    message: 'Never "unlimited" scale.', fix: 'Write "a horizontally scalable control plane with no built-in node limit", or leave it out.' },
  { id: 'W2-scale-number', severity: 'must',
    pattern: /\b(millions?|thousands?|tens\s+of\s+thousands|hundreds\s+of\s+thousands)\s+of\s+(\w+[\s-]+){0,3}?(devices|nodes|sites|clusters|edge\s+nodes)\b|\b\d{1,3}(,\d{3})+\+?\s+(devices|nodes|sites)\b|\b\d{4,}\+?\s+(devices|nodes|sites)\b/gi,
    message: 'No scale numbers until a benchmark exists.', fix: 'Drop the number.' },
  { id: 'W3-hype', severity: 'should',
    pattern: /\b(seamless(ly)?|effortless(ly)?|powerful|robust|cutting[\s-]edge|best[\s-]in[\s-]class|world[\s-]class|next[\s-]gen(eration)?|state[\s-]of[\s-]the[\s-]art|unleash\w*|supercharg\w*|blazing(ly)?[\s-]fast|game[\s-]chang\w*|revolutionar\w*|unlock(s|ing)?|empower(s|ing)?|leverag(e|es|ing)|utiliz(e|es|ing)|delve|harness\s+the\s+power|simply|easily|effortlessly|obviously)\b/gi,
    message: 'Hype or filler.', fix: 'Say what it does, or cut the word.' },
  { id: 'W4-please', severity: 'style', pattern: /\bplease\b/gi,
    message: 'No "please" in instructions.', fix: 'Delete it.' },
  { id: 'W5-em-dash', severity: 'should', pattern: /—|\s--\s/g,
    message: 'No em dashes.', fix: 'Use a full stop, comma, colon or parentheses.' },
  { id: 'W6-exclamation', severity: 'should', pattern: /[A-Za-z0-9)\]"'’]!(?=\s|$|["'’)])/g,
    message: 'No exclamation marks.', fix: 'End with a full stop.' },
  { id: 'W7-emoji', severity: 'should', pattern: /(?![©®™↔→←↑↓✓✗])\p{Extended_Pictographic}/gu,
    message: 'No emoji.', fix: 'Remove it.' },
  { id: 'W8-latin', severity: 'style', pattern: /\b(e\.g\.|i\.e\.|etc\.)/gi,
    message: 'Latin abbreviations.', fix: 'Write "for example", "that is", or finish the list.' },
];

// V1: a typed number in a current release line (from versions.json) belongs in a variable.
// Older lines (upgrade paths, history) and third-party versions are fine.
const V1 = { id: 'V1-typed-version', severity: 'should',
  message: 'A current release number is typed into the page.',
  fix: 'Use {{PLATFORM_TRAIN}}, {{EDGELET_VERSION}} or {{OPERATOR_CHART_VERSION}} in code; in prose say "the current release" or "v3.9" and link to the support matrix. "Added in <component> x.y.z" is fine.' };
const VERSION_RE = /(?<![\w.\/-])v?(\d+)\.(\d+)\.(\d+)(-(rc|beta|alpha)\.?\d+)?(?![\w-]|\.\d)/g;

export function loadVersions(file) {
  const cands = file ? [file] : [
    'src/config/versions.json',
    path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'versions.json'),
  ];
  for (const c of cands) {
    if (c && fs.existsSync(c)) {
      const j = JSON.parse(fs.readFileSync(c, 'utf8'));
      const lines = new Set();
      for (const k of ['platformTrain', 'edgeletVersion', 'operatorChartVersion']) {
        const m = String(j[k] || '').match(/^(\d+)\.(\d+)/);
        if (m) lines.add(`${m[1]}.${m[2]}`);
      }
      return { file: c, lines };
    }
  }
  return null;
}

function checkVersions(t, n, ctx, add) {
  if (!ctx.versions || ctx.versionExempt) return;
  for (const m of t.matchAll(VERSION_RE)) {
    if (!ctx.versions.lines.has(`${m[1]}.${m[2]}`)) continue;
    if (/\b(added|removed|deprecated|changed|introduced|fixed)\s+in\s+([\w-]+\s+){0,2}\**$/i.test(t.slice(0, m.index))) continue;
    add(n, V1, m[0]);
  }
}

const VENDOR_RULE = { id: 'N1-vendor-name', severity: 'should',
  pattern: /\bPoT\b|\bDatasance\b|ghcr\.io\/datasance|datasance\.com\/v3/g,
  message: 'Component pages are vendor-neutral (decision C2).',
  fix: 'Name the component, or move distribution-specific steps to the docs site. Datasance-only repos run with --vendor-ok.' };

// --- Helpers -------------------------------------------------------------------
const NAME_WORDS = new Set(('PoT Edgelet Datasance EdgeOps Console Eclipse ioFog Kubernetes NATS Router Skupper ONNX Linux ' +
  'GitHub Helm Docker Podman Controller Operator API APIs CLI YAML JSON OpenAPI REST TLS mTLS PKI RBAC OIDC Keycloak AI ' +
  'Model Knowledge Catalog Edge Kube SQLite OCI CRI CNI DNS containerd systemd macOS Windows Prometheus Grafana Docusaurus ' +
  'MQTT HTTP HTTPS gRPC GPU NVIDIA Jetson Raspberry Pi Ubuntu Debian RHEL K3s OpenShift Cloudflare Algolia I').split(' '));

function parseFrontMatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  if (!m) return null;
  const fm = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (kv) fm[kv[1]] = kv[2].replace(/^["']|["']$/g, '').trim();
  }
  return fm;
}

function titleCaseWords(text) {
  const toks = text.replace(/`[^`]*`/g, ' ').split(/\s+/).filter(Boolean);
  if (toks.length < 2 || toks.length > 10) return null;
  const bad = toks.slice(1).filter((w, i) => {
    const bare = w.replace(/^[("'&]+|[)"',;.:&?]+$/g, '');
    if (!/^[A-Z][a-z]/.test(bare)) return false;
    if (NAME_WORDS.has(bare)) return false;
    if (/[:]$/.test(toks[i])) return false;
    return true;
  });
  return bad.length >= 2 ? bad : null;
}

const words = (s) => s.match(/[A-Za-z0-9][A-Za-z0-9'&-]*/g) || [];
function sentences(text) {
  return text.replace(/\s+/g, ' ').split(/(?<=[.?!])\s+(?=[A-Z"(])/).map((s) => s.trim()).filter(Boolean);
}

// --- Lint one file -------------------------------------------------------------------
export function lint(file, text, opts = {}) {
  const scope = opts.scope || 'site';
  const contract = !!opts.contract;
  const isMdx = /\.mdx$/i.test(file);
  const findings = [];
  const lines = text.split('\n');
  const fileDisabled = new Set();
  for (const m of text.matchAll(/docs-lint-disable-file\s+([\w,-]+)/g)) m[1].split(',').forEach((r) => fileDisabled.add(r.trim()));
  const ruleOff = (id, set) => [...set].some((r) => id === r || id.startsWith(r + '-'));
  const versionExempt = VERSION_EXEMPT.test(file.replace(/\\/g, '/'));
  const vctx = { versions: opts.versions, versionExempt };

  const add = (line, rule, match, extra = {}) => findings.push({
    file, line, rule: rule.id, severity: rule.severity, match, message: rule.message, fix: rule.fix, ...extra,
  });

  // Contract rules: front matter
  const fm = parseFrontMatter(text);
  if (contract) {
    if (!fm) add(1, { id: 'C1-front-matter', severity: 'must', message: 'Listed pages need front matter.', fix: 'Add title, description and audience (contract.md, section 3).' }, '');
    else {
      if (!fm.title) add(1, { id: 'C2-title', severity: 'must', message: 'Front matter has no title.', fix: 'Add a sentence-case title.' }, '');
      if (!fm.audience || !AUDIENCES.includes(fm.audience)) add(1, { id: 'C4-audience', severity: 'must', message: `audience must be one of ${AUDIENCES.join(', ')}.`, fix: 'Set audience.' }, fm.audience || '');
    }
  }
  if (fm || contract) {
    const d = fm && fm.description;
    if (!d || d.length < 50 || d.length > 160) {
      add(1, { id: 'C3-description', severity: contract ? 'must' : 'should',
        message: `description must be 50 to 160 characters (has ${d ? d.length : 0}).`,
        fix: 'Say what the page covers and for whom, from the page body.' }, d || '');
    }
  }

  let inFront = /^---\r?$/.test(lines[0] || '');
  let inCode = false; let fence = '';
  let disableNext = new Set();
  let h1 = 0;
  const prose = []; // for document-level checks

  lines.forEach((raw, i) => {
    const n = i + 1;
    if (inFront) { if (i > 0 && /^---\r?$/.test(raw)) inFront = false; return; }
    const dis = raw.match(/docs-lint-disable-next-line\s+([\w,-]+)/);
    if (dis) { disableNext = new Set(dis[1].split(',').map((s) => s.trim())); return; }
    const off = new Set([...fileDisabled, ...disableNext]);
    disableNext = new Set();

    const fenceM = raw.match(/^\s*(```+|~~~+)(.*)$/);
    if (fenceM) {
      if (!inCode) {
        inCode = true; fence = fenceM[1];
        if (!fenceM[2].trim() && !ruleOff('S4', off)) add(n, { id: 'S4-code-language', severity: 'style', message: 'Code block has no language.', fix: 'Add bash, yaml, json, go or text.' }, raw.trim());
      } else if (raw.trim().startsWith(fence)) inCode = false;
      if (scope === 'component' && !opts.vendorOk && !ruleOff('N1', off)) checkVendor(raw, n, off, true);
      return;
    }
    if (inCode) {
      if (scope === 'component' && !opts.vendorOk && !ruleOff('N1', off)) checkVendor(raw, n, off, true);
      if (!ruleOff('V1', off) && !raw.includes('{{')) checkVersions(raw, n, vctx, add);
      return;
    }

    // MDX and Docusaurus syntax in a CommonMark page
    if (contract || (scope === 'component' && !isMdx)) {
      const mdx = /^\s*(import|export)\s/.test(raw) ? raw.trim()
        : /^\s*:::/.test(raw) ? raw.trim()
          : (raw.replace(/`[^`]*`/g, '').match(/<[A-Z][A-Za-z]*[\s/>]/) || [])[0];
      if (mdx && !ruleOff('C5', off)) add(n, { id: 'C5-commonmark', severity: 'must', message: 'Component pages are CommonMark: no JSX, imports or admonitions.', fix: 'Use plain Markdown; notices are "> **Note:** ...".' }, mdx);
    }
    if (isMdx && (/^\s*(import|export)\s/.test(raw) || /^\s*<\/?[A-Z]/.test(raw) || /^\s*\{\/\*/.test(raw))) return;
    if (/^\s*<!--/.test(raw)) return;

    // Strip what isn't prose, keep link text for the link-text check
    let t = raw;
    for (const m of t.matchAll(/(?<!!)\[([^\]]+)\]\(([^)]*)\)/g)) {
      if (/^\s*(here|click here|this|this link|this page|link|below|above)\s*$/i.test(m[1]) && !ruleOff('L1', off)) {
        add(n, { id: 'L1-link-text', severity: 'should', message: 'Link text must name the target.', fix: 'Use the target page title.' }, m[1]);
      }
    }
    if (scope === 'component' && !opts.vendorOk && !ruleOff('N1', off)) checkVendor(raw, n, off, false);
    if (!ruleOff('V1', off)) for (const c of raw.matchAll(/`([^`]*)`/g)) if (!c[1].includes('{{')) checkVersions(c[1], n, vctx, add);
    t = t.replace(/`[^`]*`/g, (s) => ' '.repeat(s.length))
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/<[^>]+>/g, ' ').replace(/https?:\/\/\S+/g, '').replace(/\{[^}]*\}/g, ' ');
    if (!t.trim()) return;

    const h = t.match(/^\s*(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (h) {
      if (h[1].length === 1) h1 += 1;
      const bad = titleCaseWords(h[2]);
      if (bad && !ruleOff('S2', off)) add(n, { id: 'S2-title-case', severity: 'style', message: 'Headings are in sentence case.', fix: 'Capitalise only the first word and names.' }, bad.join(' '));
      if (/[.:!]$/.test(h[2]) && !ruleOff('S3', off)) add(n, { id: 'S3-heading-punctuation', severity: 'style', message: 'Headings don\'t end in punctuation.', fix: 'Remove it.' }, h[2]);
    } else prose.push({ n, t });

    if (!ruleOff('V1', off)) checkVersions(t, n, vctx, add);
    for (const r of RULES) {
      if (r.scope && r.scope !== scope) continue;
      if (ruleOff(r.id, off)) continue;
      for (const m of t.matchAll(r.pattern)) {
        if (r.test && !r.test(m[0], t)) continue;
        add(n, r, m[0].trim());
      }
    }
    if (!h && !ruleOff('S1', off)) {
      for (const s of sentences(t)) {
        const c = words(s).length;
        if (c > 30) add(n, { id: 'S1-long-sentence', severity: 'style', message: `Sentence has ${c} words.`, fix: 'Split it. Aim for under 20 words.' }, s.slice(0, 60) + '...');
      }
    }
  });

  function checkVendor(raw, n, off, inCodeLine) {
    const src = inCodeLine ? raw : raw.replace(/\]\([^)]*\)/g, ']');
    for (const m of src.matchAll(VENDOR_RULE.pattern)) add(n, VENDOR_RULE, m[0]);
  }

  if (contract && h1 !== 1 && !ruleOff('C6', fileDisabled)) {
    add(1, { id: 'C6-one-h1', severity: 'should', message: `A listed page has exactly one "# " heading (has ${h1}).`, fix: 'Start the body with one H1 that matches the title.' }, '');
  }
  // Eclipse ioFog in full at first mention
  if (!ruleOff('G12', fileDisabled)) {
    const first = prose.find((p) => /\bioFog\b/.test(p.t));
    if (first && !/Eclipse\s+ioFog/.test(first.t)) add(first.n, { id: 'G12-eclipse-iofog', severity: 'style', message: 'Name the upstream project in full at first mention.', fix: 'Write "Eclipse ioFog".' }, 'ioFog');
  }
  return findings;
}

// --- Manifest --------------------------------------------------------------------
// A small reader for the docs.yaml subset in contract.md (no YAML dependency).
export function readManifest(file) {
  const text = fs.readFileSync(file, 'utf8');
  const out = { contract: null, component: null, index: null, pages: [] };
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\s+#.*$/, '');
    let m;
    if ((m = line.match(/^contract:\s*(\S+)/))) out.contract = m[1];
    else if ((m = line.match(/^component:\s*(\S+)/))) out.component = m[1];
    else if ((m = line.match(/^index:\s*(\S+)/))) out.index = m[1];
    else if ((m = line.match(/^\s*-\s+(?:path:\s*)?([^\s:]+\.(?:md|ya?ml|json))\s*$/))) out.pages.push({ path: m[1], type: 'page' });
    else if ((m = line.match(/^\s+type:\s*(\S+)/)) && out.pages.length) out.pages[out.pages.length - 1].type = m[1];
  }
  return out;
}

export function lintManifest(file, opts) {
  const findings = [];
  const add = (rule, match, message, fix, severity = 'must') => findings.push({ file, line: 1, rule, severity, match, message, fix });
  const man = readManifest(file);
  const base = path.dirname(file);
  if (man.contract !== '1') add('M1-contract', String(man.contract), 'docs.yaml needs "contract: 1".', 'Add it.');
  if (!man.component) add('M2-component', '', 'docs.yaml needs "component".', 'Add the repo name in lower case.');
  if (!man.pages.length) add('M3-pages', '', 'docs.yaml lists no pages.', 'List the pages to publish under sections.');
  const seen = new Map();
  const pages = man.index ? [{ path: man.index, type: 'page', index: true }, ...man.pages] : man.pages;
  if (!man.index) add('M5-index', '', 'docs.yaml has no index page.', 'Set index: to the page served at /reference/<component>/.', 'should');
  const toLint = [];
  for (const p of pages) {
    const abs = path.join(base, p.path);
    if (!fs.existsSync(abs)) { add('M4-missing', p.path, 'Listed file does not exist.', 'Fix the path or remove the entry.'); continue; }
    if (!p.index) {
      const key = path.basename(p.path).replace(/\.(md|ya?ml|json)$/, '').toLowerCase();
      if (seen.has(key)) add('M6-duplicate-name', p.path, `File name clashes with ${seen.get(key)}: both map to /reference/${man.component}/${key}/.`, 'Rename one of them.');
      else seen.set(key, p.path);
    }
    if (p.type === 'page' && /\.md$/i.test(p.path)) toLint.push(abs);
  }
  for (const abs of [...new Set(toLint)]) {
    const text = fs.readFileSync(abs, 'utf8');
    findings.push(...lint(abs, text, { ...opts, contract: true }));
    for (const m of text.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)) {
      if (/^https?:/.test(m[1])) continue;
      const img = path.join(path.dirname(abs), m[1]);
      if (fs.existsSync(img) && fs.statSync(img).size > 300 * 1024) {
        findings.push({ file: abs, line: 1, rule: 'C7-image-size', severity: 'should', match: m[1], message: `Image is ${Math.round(fs.statSync(img).size / 1024)} KB; the limit is 300 KB.`, fix: 'Compress it or use SVG.' });
      }
    }
  }
  return findings;
}

// --- CLI ---------------------------------------------------------------------------
function walk(p, out) {
  const st = fs.statSync(p);
  if (st.isDirectory()) {
    for (const e of fs.readdirSync(p)) {
      if (['node_modules', 'build', '.docusaurus', '.git', 'generated'].includes(e)) continue;
      walk(path.join(p, e), out);
    }
  } else if (/\.mdx?$/i.test(p)) out.push(p);
}

const RANK = { must: 0, should: 1, style: 2 };
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  const val = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  const scope = val('--scope') || 'site';
  const min = val('--min') || 'style';
  const manifest = val('--manifest');
  const opts = { scope, vendorOk: args.includes('--vendor-ok'), versions: loadVersions(val('--versions')) };
  const valued = new Set(['--scope', '--min', '--manifest', '--versions']);
  const files = args.filter((a, i) => !a.startsWith('--') && !valued.has(args[i - 1]));
  if (!['site', 'component'].includes(scope) || !RANK.hasOwnProperty(min) || (!files.length && !manifest)) {
    console.error('usage: docs-lint.mjs [--scope site|component] [--vendor-ok] [--json] [--min must|should|style] [--manifest docs/docs.yaml] [file|dir|-] ...');
    process.exit(2);
  }
  let all = [];
  if (manifest) all = all.concat(lintManifest(manifest, opts));
  const paths = [];
  for (const f of files) { if (f === '-') paths.push('-'); else walk(f, paths); }
  for (const f of paths) {
    const text = f === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(f, 'utf8');
    all = all.concat(lint(f === '-' ? 'stdin.md' : f, text, opts));
  }
  all = all.filter((x) => RANK[x.severity] <= RANK[min]);
  if (args.includes('--json')) console.log(JSON.stringify(all, null, 2));
  else {
    for (const x of all) console.log(`${x.file}:${x.line}  ${x.severity.toUpperCase()}  ${x.rule}  "${x.match}"\n    ${x.message} ${x.fix}`);
    const c = (s) => all.filter((x) => x.severity === s).length;
    console.log(`\n${all.length} findings: ${c('must')} must, ${c('should')} should, ${c('style')} style`);
  }
  process.exitCode = all.some((x) => x.severity !== 'style') ? 1 : 0;
}
