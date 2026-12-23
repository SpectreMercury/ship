// Pure helpers: no processes, no network. Tested in test/lib.test.mjs.
import { createHash } from 'node:crypto';
import { publishErrors } from './publish.mjs';
import { targetErrors } from './targets.mjs';

/** Quote a value for a POSIX shell. */
export const sq = (v) => `'${String(v).replaceAll("'", `'\\''`)}'`;

/** Replace {name} and {service.port}; an unknown name is a config mistake, except shell ${...}. */
export function fill(text, vars) {
  return String(text).replace(/(\$?)\{([a-zA-Z][\w.-]*)\}/g, (all, dollar, key) => {
    if (dollar) return all;
    if (!(key in vars)) throw new Error(`unknown placeholder {${key}}`);
    return vars[key];
  });
}

export const fillEnv = (env = {}, vars) =>
  Object.fromEntries(Object.entries(env).map(([k, v]) => [k, fill(v, vars)]));

export function validateConfig(c) {
  const bad = [];
  if (!c || typeof c !== 'object') throw new Error('ship.config.mjs must export default an object');
  if (!/^[a-z0-9][a-z0-9-]*$/.test(c.name ?? '')) bad.push('name: lower-case letters, digits and dashes');
  if (!Object.keys(c.check?.lanes ?? {}).length) bad.push('check.lanes: at least one lane');
  for (const [n, lane] of Object.entries(c.check?.lanes ?? {})) if (!lane.run?.length) bad.push(`check.lanes.${n}.run: at least one command`);
  if (c.publish) bad.push(...publishErrors(c.publish));
  const server = !c.publish || c.target || c.deploy; // a package needs no server
  if (server) bad.push(...targetErrors(c.target));
  if (![undefined, false, 'warn', 'high', 'block'].includes(c.security?.audit)) bad.push('security.audit: "high", "block", "warn" or false');
  const allow = c.security?.allow;
  if (allow !== undefined && !(Array.isArray(allow) && allow.every((id) => typeof id === 'string'))) bad.push('security.allow: a list of advisory ids');
  if (server && !c.deploy?.scripts?.length) bad.push('deploy.scripts: at least one file');
  if (server && !c.deploy?.success) bad.push('deploy.success: the exact line the last script prints when it is done');
  if (bad.length) throw new Error(`ship.config.mjs is not valid:\n  - ${bad.join('\n  - ')}`);
  return { branch: 'main', ...c };
}

/** Exit code of a job that found the lock taken (EX_TEMPFAIL). */
export const BUSY = 75;

/**
 * One self-contained script that runs every stage in order and records the exit
 * code. Stages travel as base64 so their text needs no quoting. With `lock`, a
 * second job on the same lock file stops at once instead of running alongside.
 */
export function bundle({ dir, stages, env = {}, lock }) {
  const head = Object.entries(env).map(([k, v]) => `${k}=${sq(v)}\n`).join('');
  const lines = ['#!/usr/bin/env bash', 'set -uo pipefail', `cd ${sq(dir)}`, 'rc=0'];
  if (lock) lines.push(`exec 9>>${sq(lock)}`,
    `flock -n 9 || { rc=${BUSY}; echo 'another deploy or rollback of this project is running on the server'; }`);
  stages.forEach(({ name, text, args = [] }, i) => {
    const file = `stage-${i}.sh`;
    const body = Buffer.from(head + text).toString('base64');
    lines.push(`if [ "$rc" = 0 ]; then echo ${sq(`▶ ${name}`)}`,
      `  printf %s ${body} | base64 -d > ${file} && bash ${[`${dir}/${file}`, ...args].map(sq).join(' ')} </dev/null${lock ? ' 9>&-' : ''} || rc=$?`, 'fi');
  });
  lines.push('echo "$rc" > exit.tmp && mv exit.tmp exit', 'exit "$rc"', '');
  return lines.join('\n');
}

export const sha256 = (text) => createHash('sha256').update(text).digest('hex');

/**
 * Receives the bundle on stdin and starts it as a systemd unit, so it outlives
 * the SSH connection. Safe to send again: a cut-off upload fails its checksum
 * and a job that already started is left alone.
 */
export function startLine({ dir, unit, sum }) {
  return [
    'set -e; umask 077',
    `mkdir -p ${sq(dir)}; cd ${sq(dir)}`,
    'if [ -e log ]; then echo ship-started; exit 0; fi',
    'cat > run.tmp',
    `echo ${sq(`${sum}  run.tmp`)} | sha256sum -c --quiet -`,
    'mv run.tmp run.sh',
    `systemd-run --quiet --collect --unit=${unit} -p StandardOutput=append:${dir}/log -p StandardError=append:${dir}/log bash ${dir}/run.sh`,
    'for i in 1 2 3 4 5; do [ -e log ] && break; sleep 1; done',
    'echo ship-started',
  ].join('\n');
}

export function pollLine({ dir, unit, offset }) {
  return [
    `cd ${sq(dir)} || exit 1`,
    `active=$(systemctl is-active ${unit} || true)`,
    'state=running; if [ -e exit ]; then state=$(cat exit); elif [ "$active" != active ] && [ "$active" != activating ]; then state=lost; fi',
    `size=$(stat -c %s log 2>/dev/null || echo ${offset})`,
    `if [ "$size" -gt ${offset} ]; then tail -c +${offset + 1} log | head -c $((size - ${offset})); fi`,
    'printf "\\n@@ship %s %s\\n" "$size" "$state"',
  ].join('\n');
}

/** Split a poll reply into new log text, the next offset and the job's state. Null when it was cut off. */
export function parsePoll(out) {
  const m = /\n@@ship (\d+) (running|lost|\d+)\n$/.exec(out);
  return m && { text: out.slice(0, m.index), offset: Number(m[1]), state: m[2] };
}
