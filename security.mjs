// Finds secrets in a git diff. Pure: no processes, no network. Tested in test/security.test.mjs.

// Formats that are unmistakable: these stop a release.
const KNOWN = [
  ['private key', /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/],
  ['AWS access key', /\b(?:AKIA|ASIA)[A-Z2-7]{16}\b/],
  ['Alibaba Cloud access key', /\bLTAI[A-Za-z0-9]{12,26}\b/],
  ['Tencent Cloud secret id', /\bAKID[A-Za-z0-9]{32}\b/],
  ['Google API key', /\bAIza[\w-]{35}(?![\w-])/],
  ['Azure storage key', /\bAccountKey=[A-Za-z0-9+/]{86}==/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_\w{60,})\b/],
  ['GitLab token', /\bglpat-[\w-]{20,}/],
  ['npm token', /\bnpm_[A-Za-z0-9]{36}\b/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{20,}/],
  ['Stripe live key', /\b[rs]k_live_[A-Za-z0-9]{20,}/],
  ['Anthropic API key', /\bsk-ant-[\w-]{32,}/],
  ['OpenAI API key', /\bsk-(?:proj|svcacct|admin)-[\w-]{32,}/],
];
// A guess from the name and the look of the value: only a warning.
const ASSIGNED = /(?:secret|passwo?r?d|token|api[_-]?key|access[_-]?key|private[_-]?key)[\w-]*["']?\s*[:=]\s*["'`]?([A-Za-z0-9+/_=-]{20,})(?![\w(.[+/=-])/i;
// Examples and tests are full of made-up values; there only the unmistakable formats count.
const SAMPLE = /(?:^|[/._-])(?:examples?|samples?|template|tests?|spec|fixtures?|__tests__)(?:[/._-]|$)/i;
const SECRET_FILE = /(?:^|\/)(?:\.env(?:\.(?:local|prod|production|staging))?|id_(?:rsa|dsa|ecdsa|ed25519)|[^/]+\.(?:p12|pfx|jks|keystore))$/;
export const ALLOW = 'ship:allow-secret';

function entropy(s) {
  const n = {};
  for (const c of s) n[c] = (n[c] ?? 0) + 1;
  return -Object.values(n).reduce((sum, k) => sum + (k / s.length) * Math.log2(k / s.length), 0);
}
const looksRandom = (v) => !/^0x/i.test(v) && /\d/.test(v) && /[a-z]/i.test(v) && entropy(v) >= 3.8 && !/example|placeholder|changeme|your[_-]|test|dummy|x{6}/i.test(v);

/** What is wrong with one line, or null. Never returns the secret itself. */
export function scanLine(line) {
  if (line.includes(ALLOW)) return null;
  for (const [what, re] of KNOWN) if (re.test(line)) return { what, block: true };
  const m = ASSIGNED.exec(line);
  return m && looksRandom(m[1]) ? { what: 'value that looks like a secret', block: false } : null;
}

/** Findings in the added lines and files of `git diff` / `git log -p` output. */
export function scanDiff(diff, ignore = []) {
  const found = new Map();
  let file = null; let line = 0; let header = false; let added = false;
  const skip = () => file === null || ignore.some((p) => file === p || file.startsWith(p.endsWith('/') ? p : `${p}/`));
  const add = (f) => { const k = `${f.file}:${f.line}:${f.what}`; if (!found.has(k)) found.set(k, f); };
  for (const l of diff.split('\n')) {
    if (l.startsWith('diff --git ')) {
      header = true; added = false;
      file = / b\/(.*)$/.exec(l)?.[1] ?? null; // empty and binary files have no +++ line
    } else if (header && l.startsWith('new file mode')) added = true;
    else if (header && l.startsWith('rename to ')) { file = l.slice(10); added = true; }
    else if (header && l.startsWith('+++ ')) file = l === '+++ /dev/null' ? null : l.slice(6).replace(/\t$/, '');
    else if (l.startsWith('@@ ')) { header = false; line = Number(/\+(\d+)/.exec(l)?.[1] ?? 0); }
    else if (!header && l.startsWith('+')) {
      if (!skip()) { const hit = scanLine(l.slice(1)); if (hit && (hit.block || !SAMPLE.test(file))) add({ file, line, ...hit }); }
      line++;
    }
    if (header && added && !skip() && SECRET_FILE.test(file)) add({ file, line: 0, what: 'file that normally holds secrets', block: true });
  }
  return [...found.values()];
}

/** Lock files that the vulnerability scan understands. */
export const isLockfile = (path) => !/(?:^|\/)(?:node_modules|vendor)\//.test(path) &&
  /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lock|go\.mod|Cargo\.lock|requirements\.txt|poetry\.lock|uv\.lock|Pipfile\.lock|Gemfile\.lock|composer\.lock)$/.test(path);

export const SEVERITIES = ['critical', 'high', 'medium', 'low', 'unknown'];
const LABEL = { CRITICAL: 'critical', HIGH: 'high', MODERATE: 'medium', MEDIUM: 'medium', LOW: 'low' };
const fromScore = (s) => (s >= 9 ? 'critical' : s >= 7 ? 'high' : s >= 4 ? 'medium' : s > 0 ? 'low' : 'unknown');

/**
 * The advisories in `osv-scanner --format json` output, worst first. `mode` is
 * security.audit: 'high' blocks high and critical, 'block' everything, 'warn'
 * nothing. Advisories named in `allow`, by any of their ids, never block.
 */
export function rateAdvisories(report, mode, allow = []) {
  const allowed = new Set(allow.map((id) => id.toUpperCase()));
  const found = [];
  for (const { source, packages } of report.results) for (const { package: pkg, groups = [], vulnerabilities = [] } of packages) for (const g of groups) {
    const ids = [...new Set([...g.ids, ...(g.aliases ?? [])])];
    const details = vulnerabilities.filter((v) => g.ids.includes(v.id));
    // Databases disagree or leave the rating out, so the worst one counts. A malicious package has no rating at all.
    const ratings = [fromScore(Number(g.max_severity)), ...details.map((v) => LABEL[String(v.database_specific?.severity).toUpperCase()] ?? 'unknown')];
    if (ids.some((id) => id.startsWith('MAL-'))) ratings.push('critical');
    const severity = SEVERITIES.find((s) => ratings.includes(s));
    const fixed = details.flatMap((v) => v.affected ?? []).filter((a) => a.package?.name === pkg.name)
      .flatMap((a) => a.ranges ?? []).filter((r) => r.type !== 'GIT').flatMap((r) => r.events ?? []).flatMap((e) => e.fixed ?? []);
    const exempt = ids.some((id) => allowed.has(id.toUpperCase()));
    found.push({
      file: source.path.replace(/^\/src\//, ''), name: pkg.name, version: pkg.version, severity, fixed: [...new Set(fixed)], allowed: exempt,
      id: ids.find((id) => id.startsWith('GHSA-')) ?? ids[0],
      block: !exempt && (mode === 'block' || (mode === 'high' && ['critical', 'high'].includes(severity))),
    });
  }
  return found.sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity));
}
