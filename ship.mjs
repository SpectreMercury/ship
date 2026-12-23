#!/usr/bin/env node
/**
 * ship: check one commit on this machine, push it, deploy it to your server.
 * Each project describes itself in ship.config.mjs; see README.md.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve, dirname } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { bundle, fill, fillEnv, parsePoll, pollLine, sha256, startLine, validateConfig } from './lib.mjs';
import { configText, detect, scriptText } from './init.mjs';
import { cargoPackage, changelogNotes, crateIndexPath, isPrerelease, nextVersion, npmPackage, releaseChangelog, setCargoLockVersion, setCargoVersion, setNpmLockVersion, setNpmVersion } from './publish.mjs';
import { lookupCommand, parseAddress, sshCommand } from './targets.mjs';
import { ALLOW, isLockfile, rateAdvisories, scanDiff } from './security.mjs';

const CONFIG = 'ship.config.mjs';
const CACHE = process.env.SHIP_CACHE ?? join(homedir(), '.cache/ship');
const OSV = 'ghcr.io/google/osv-scanner:v2.5.1';
const HERE = dirname(fileURLToPath(import.meta.url));
const HELP = `ship [commit]            check, push and deploy (default: HEAD)
ship check [commit]      only run the checks; nothing is pushed or deployed
ship security [commit]   look for secrets and vulnerable dependencies in the whole commit
ship status              what is live, and which commits are waiting
ship follow              reattach to the last deploy after losing the connection
ship smoke               run the project's smoke check
ship rollback            put the previous release back
ship publish [version]   publish a package to npm or crates.io; version is
                         patch, minor, major or 1.2.3 (default: as it is)
ship init                write a starter ${CONFIG} (Node.js and Rust are recognised)

  -y, --yes              do not ask for confirmation
  --dry-run              rollback, publish: change nothing
  --package              init: for a package instead of a service
  --only a,b             check: run only these lanes
  --fresh                run lanes again even if they passed for this commit
  --skip-checks "why"    emergency: deploy without passing checks`;

class Stop extends Error {}
const stop = (m) => { throw new Stop(m); };
const color = (n) => (s) => (process.stdout.isTTY ? `\x1b[${n}m${s}\x1b[0m` : s);
const [red, green, yellow, dim, bold] = [31, 32, 33, 2, 1].map(color);
const took = (t) => { const s = Math.round((Date.now() - t) / 1000); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`; };

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 28, ...opts });
  if (r.error) stop(`${cmd}: ${r.error.message}`);
  return { code: r.status ?? 1, out: r.stdout ?? '', err: r.stderr ?? '' };
}
function must(cmd, args, opts) {
  const r = run(cmd, args, opts);
  if (r.code) stop(`${cmd} ${args.slice(0, 3).join(' ')} failed:\n${(r.err || r.out).trim()}`);
  return r.out.trim();
}
const git = (...a) => must('git', a);
const isAncestor = (a, b) => run('git', ['merge-base', '--is-ancestor', a, b]).code === 0;

// ── Cleanup: containers, worktrees and child processes never outlive ship ──
const cleanups = [];
const children = new Set();
async function cleanup() {
  for (const c of children) { try { process.kill(-c.pid, 'SIGTERM'); } catch { /* already gone */ } }
  while (cleanups.length) { try { await cleanups.pop()(); } catch (e) { console.error(dim(`cleanup: ${e.message}`)); } }
}
for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]])
  process.once(sig, () => { console.error(`\n${sig}`); void cleanup().then(() => process.exit(code)); });

/** The config and scripts come from the commit being shipped, not from the working folder. */
async function loadConfig(sha) {
  const r = run('git', ['show', `${sha}:${CONFIG}`]);
  if (r.code) stop(`${CONFIG} is not in commit ${sha.slice(0, 7)}. Run "ship init", fill it in and commit it.`);
  mkdirSync(CACHE, { recursive: true });
  const file = join(CACHE, `config-${process.pid}.mjs`);
  writeFileSync(file, r.out);
  try { return validateConfig((await import(pathToFileURL(file).href)).default); } finally { rmSync(file, { force: true }); }
}
const fileAt = (sha, path) => {
  const r = run('git', ['show', `${sha}:${path}`]);
  if (r.code) stop(`${path} is not in commit ${sha.slice(0, 7)}`);
  return r.out;
};

function shell(cmd, { cwd, env, log }) {
  return new Promise((done) => {
    const child = spawn('bash', ['-euo', 'pipefail', '-c', cmd], { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    children.add(child);
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    child.on('error', (e) => { children.delete(child); log.write(`${e.message}\n`); done(127); });
    child.on('close', (code) => { children.delete(child); done(code ?? 1); });
  });
}

// ── Checks ──
async function startServices(services, tag) {
  const vars = {};
  for (const [name, s] of Object.entries(services ?? {})) {
    const id = `ship-${tag}-${name}`;
    cleanups.push(() => run('docker', ['rm', '-fv', id]));
    must('docker', ['run', '-d', '--name', id, '--label', 'ship', ...Object.entries(s.env ?? {}).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
      ...(s.args ?? []), '-p', `127.0.0.1::${s.port}`, s.image, ...(s.command ?? [])]);
    vars[`${name}.port`] = must('docker', ['port', id, String(s.port)]).split('\n')[0].split(':').pop();
    vars[`${name}.container`] = id;
  }
  await Promise.all(Object.entries(services ?? {}).map(async ([name, s]) => {
    if (!s.ready) return;
    for (let i = 0; ; i++) {
      if (run('docker', ['exec', vars[`${name}.container`], 'sh', '-c', s.ready]).code === 0) return;
      if (i >= 60) stop(`${name} (${s.image}) did not become ready`);
      await sleep(1000);
    }
  }));
  return vars;
}

async function check(config, sha, { only, fresh }) {
  const passed = join(CACHE, config.name, sha);
  mkdirSync(passed, { recursive: true });
  const all = Object.keys(config.check.lanes);
  const unknown = (only ?? []).filter((n) => !all.includes(n));
  if (unknown.length) stop(`no such lane: ${unknown.join(', ')} (have ${all.join(', ')})`);
  const lanes = (only ?? all).filter((n) => fresh || !existsSync(join(passed, `${n}.ok`)));
  const cached = (only ?? all).filter((n) => !lanes.includes(n));
  if (cached.length) console.log(green(`✓ already passed for ${sha.slice(0, 7)}: ${cached.join(', ')}`));
  if (!lanes.length) return;

  const started = Date.now();
  const tag = `${config.name}-${sha.slice(0, 7)}-${process.pid}`;
  const dir = join(CACHE, 'work', tag);
  cleanups.push(() => { run('git', ['worktree', 'remove', '--force', dir]); rmSync(dir, { recursive: true, force: true }); });
  git('worktree', 'add', '--detach', '--quiet', dir, sha);

  const needed = new Set(lanes.flatMap((n) => config.check.lanes[n].services ?? []));
  const services = Object.fromEntries([...needed].map((n) => [n, config.check.services?.[n] ?? stop(`check.services.${n} is not defined`)]));
  const vars = { sha, dir, ...(await startServices(services, tag)) };
  const { SHIP_CACHE: _, ...parent } = process.env;
  const base = { ...parent, CI: '1', ...fillEnv(config.check.env, vars) };

  const logOf = (n) => join(passed, `${n}.log`);
  const execute = async (name, commands, env) => {
    const t = Date.now();
    const log = createWriteStream(logOf(name));
    for (const raw of commands) {
      const cmd = fill(raw, vars);
      log.write(`$ ${cmd}\n`);
      const code = await shell(cmd, { cwd: dir, env, log });
      if (code) {
        await new Promise((r) => log.end(r));
        console.log(red(`✗ ${name} (${took(t)}): ${cmd}`));
        console.log(readFileSync(logOf(name), 'utf8').trimEnd().split('\n').slice(-40).map((l) => dim(`  │ ${l}`)).join('\n'));
        console.log(`  full log: ${logOf(name)}`);
        return false;
      }
    }
    await new Promise((r) => log.end(r));
    console.log(green(`✓ ${name}`) + dim(` (${took(t)})`));
    return true;
  };

  console.log(bold(`Checking ${sha.slice(0, 7)} in a clean copy: ${lanes.join(', ')}`));
  if (config.check.setup?.length && !(await execute('setup', config.check.setup, base))) stop('setup failed');
  // Every lane runs to its end, so one run shows all failures and a retry repeats only those.
  const results = await Promise.all(lanes.map(async (name) => {
    const lane = config.check.lanes[name];
    const ok = await execute(name, lane.run, { ...base, ...fillEnv(lane.env, vars) });
    if (ok) writeFileSync(join(passed, `${name}.ok`), new Date().toISOString());
    return ok;
  }));
  await cleanup();
  if (results.includes(false)) stop(`checks failed after ${took(started)}; nothing was pushed or deployed`);
  console.log(green(`✓ all checks passed`) + dim(` (${took(started)})`));
}

// ── Security ──
const DIFF = ['--no-color', '--no-ext-diff', '--no-textconv', '--unified=0', '--src-prefix=a/', '--dst-prefix=b/'];
const diffGit = (...a) => must('git', ['-c', 'core.quotePath=false', ...a]);

/** Stops when a secret is about to be pushed. Without a base the whole commit is searched. */
function scanSecrets(config, sha, base) {
  if (config.security?.secrets === false) return console.log(yellow('secret scan is off in the config'));
  const empty = must('git', ['hash-object', '-t', 'tree', '--stdin'], { input: '' });
  // Every unpushed commit counts: a secret removed by a later commit still ends up in the pushed history.
  const diff = diffGit('diff', ...DIFF, base ?? empty, sha) + (base ? `\n${diffGit('log', '-p', '--no-merges', '--format=', ...DIFF, `${base}..${sha}`)}` : '');
  const found = scanDiff(diff, config.security?.ignore);
  for (const f of found) console.log((f.block ? red : yellow)(`${f.block ? '✗' : '!'} ${f.file}${f.line ? `:${f.line}` : ''}: ${f.what}`));
  if (found.some((f) => f.block)) stop(`secrets found; nothing was pushed or deployed. Remove them from the commits themselves, not in a new commit.
A false alarm: put "${ALLOW}" on the line or list the path in security.ignore.`);
  console.log(green('✓ no known secrets') + dim(base ? ' in the commits to push' : ' in this commit'));
}

/** Known vulnerabilities in the lock files, from osv.dev. */
async function audit(config, sha) {
  const mode = config.security?.audit ?? 'high';
  if (!mode) return;
  const files = diffGit('ls-tree', '-r', '-z', '--name-only', sha).split('\0').filter(isLockfile);
  if (!files.length) return;
  const unavailable = (why) => (mode === 'block' ? stop(`dependency scan could not run: ${why}`) : console.log(yellow(`! dependencies were NOT checked for vulnerabilities: ${why}`)));
  if (spawnSync('docker', ['info'], { stdio: 'ignore', timeout: 20_000 }).status !== 0) return unavailable('Docker is not running');
  const dir = join(CACHE, 'audit', `${config.name}-${process.pid}`);
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  for (const f of files) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), fileAt(sha, f)); }
  const name = `ship-audit-${config.name}-${process.pid}`;
  cleanups.push(() => run('docker', ['rm', '-f', name]));
  // Copied in, not mounted: the Docker machine may not see this folder.
  const docker = (...a) => spawnSync('docker', a, { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 180_000 });
  let r = docker('create', '--name', name, OSV, 'scan', 'source', '--format', 'json', ...files.map((f) => `--lockfile=/src/${f}`));
  if (!r.error && r.status === 0) r = docker('cp', `${dir}/.`, `${name}:/src`);
  if (!r.error && r.status === 0) r = docker('start', '--attach', name);
  else if (!r.error) return unavailable(r.stderr.trim().split('\n').at(-1));
  if (r.error) return unavailable(r.error.message);
  if (r.status === 0) return console.log(green('✓ no known vulnerable dependencies'));
  if (r.status !== 1) return unavailable(r.stderr.trim().split('\n').at(-1) || `osv-scanner exit code ${r.status}`);
  let found;
  try { found = rateAdvisories(JSON.parse(r.stdout), mode, config.security?.allow); } catch (e) { return unavailable(`unexpected osv-scanner output: ${e.message}`); }
  for (const f of found) {
    const line = `${f.block ? '✗' : '!'} ${f.severity.padEnd(8)} ${f.name} ${f.version}  ${f.id}  ${f.fixed.length ? `fixed in ${f.fixed.join(', ')}` : 'no fix listed'}  (${f.file})${f.allowed ? '  allowed in the config' : ''}`;
    console.log((f.block ? red : f.allowed ? dim : yellow)(line));
  }
  const blocking = found.filter((f) => f.block).length;
  if (blocking) stop(`vulnerable dependencies: ${blocking} of ${found.length} advisories stop the release; nothing was pushed or deployed. Details: https://osv.dev/<id>
Update the packages. If one does not affect you, list its id in security.allow.`);
  console.log(yellow(`! vulnerable dependencies: ${found.length}, none stops the release with these settings`));
}

// ── Server ──
let address; // looked up once per run
function addressOf(target) {
  const lookup = lookupCommand(target);
  if (!lookup) return undefined;
  try { return parseAddress(target, must(...lookup, { timeout: 60_000 })); } catch (e) { return stop(e.message); }
}

function remote(config, line, { input, timeout = 60_000 } = {}) {
  const [cmd, args] = sshCommand(config.target, line, address ??= addressOf(config.target));
  return new Promise((done) => {
    const child = spawn(cmd, args, { detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    children.add(child);
    let out = ''; let err = '';
    child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
    child.stderr.setEncoding('utf8').on('data', (d) => { err += d; });
    child.stdin.on('error', () => {});
    const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }, timeout);
    const end = (code) => { clearTimeout(timer); children.delete(child); done({ code, out, err }); };
    child.on('error', (e) => { err += e.message; end(127); });
    child.on('close', (code) => end(code ?? 1));
    child.stdin.end(input ?? '');
  });
}

const lastFile = (config) => join(CACHE, config.name, 'last.json');

/** Start scripts on the server and follow them to the end. */
async function job(config, kind, sha, stages, { env, success, lock } = {}) {
  const stamp = new Date().toISOString().replace(/\D/g, ''); // to the millisecond: the same name twice would count as the same job
  const unit = `ship-${config.name}-${kind}-${stamp}`;
  const j = { unit, dir: `/var/lib/ship/${config.name}/${kind}-${stamp}-${sha.slice(0, 7)}`, kind, sha, success };
  const script = bundle({ dir: j.dir, stages, env, lock: lock && `/var/lib/ship/${config.name}/lock` });
  const line = startLine({ ...j, sum: sha256(script) });
  mkdirSync(dirname(lastFile(config)), { recursive: true });
  writeFileSync(lastFile(config), JSON.stringify(j));
  for (let i = 1; ; i++) {
    const r = await remote(config, line, { input: script });
    if (r.code === 0 && r.out.includes('ship-started')) break;
    if (i >= 4) stop(`could not start the ${kind} on the server:\n${r.err.trim().slice(-800)}\nIt may still have started; "ship follow" tells.`);
    console.log(yellow(`connection trouble, retrying (${i}/3)…`));
    await sleep(3000 * i);
  }
  await follow(config, j);
}

async function follow(config, j) {
  console.log(dim(`running on the server as ${j.unit}; it continues if this connection drops`));
  let offset = 0; let lastContact = Date.now(); let tail = ''; let warned = false;
  for (;;) {
    const r = await remote(config, pollLine({ ...j, offset }));
    const p = parsePoll(r.out);
    if (!p) {
      if (Date.now() - lastContact > 10 * 60_000) stop('no contact with the server for 10 minutes. The job goes on there; run "ship follow" to reattach.');
      if (!warned) console.log(yellow('lost contact, reconnecting…'));
      warned = true;
      await sleep(5000);
      continue;
    }
    lastContact = Date.now(); warned = false; offset = p.offset;
    if (p.text) { process.stdout.write(p.text); tail = (tail + p.text).slice(-20_000); }
    if (p.state !== 'running') {
      if (p.state === 'lost') stop(`${j.kind} was cut off on the server (killed or rebooted). Log: ${j.dir}/log`);
      if (p.state !== '0') stop(`${j.kind} failed with exit code ${p.state}. Log on the server: ${j.dir}/log`);
      if (j.success && !tail.split('\n').includes(j.success)) stop(`${j.kind} ended without its final line "${j.success}"`);
      return;
    }
    await sleep(6000);
  }
}

const stagesOf = (sha, files, args) => files.map((f) => ({ name: f, text: fileAt(sha, f), args }));

async function smoke(config, sha) {
  if (!config.smoke) return console.log(dim('no smoke check configured'));
  await job(config, 'smoke', sha, stagesOf(sha, [config.smoke]));
  console.log(green('✓ smoke check passed'));
}

async function confirm(question, yes) {
  if (yes) return;
  if (!process.stdin.isTTY) stop('not a terminal: pass --yes to go ahead');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`${question} [y/N] `);
  rl.close();
  if (!/^y(es)?$/i.test(answer.trim())) stop('cancelled');
}

function fetchBase(config) {
  git('fetch', '--quiet', 'origin', config.branch);
  return git('rev-parse', 'FETCH_HEAD');
}
const mustContain = (config, sha, base) => isAncestor(base, sha) ||
  stop(`${sha.slice(0, 7)} does not contain the latest origin/${config.branch} (${base.slice(0, 7)}). Rebase or merge first.`);

async function deployedSha(config) {
  if (!config.deploy.deployedShaFile) return null;
  for (let i = 0; i < 3; i++) {
    const r = await remote(config, `echo "ship-sha:$(cat '${config.deploy.deployedShaFile}' 2>/dev/null)"`);
    const m = /ship-sha:([0-9a-f]{40})?/.exec(r.out);
    if (r.code === 0 && m) return m[1] ?? null;
    await sleep(2000);
  }
  return stop('could not reach the server');
}

async function release(config, sha, o) {
  const base = fetchBase(config);
  mustContain(config, sha, base);
  const live = await deployedSha(config);
  if (live === sha) console.log(yellow('This commit is already live; it will be deployed again.'));
  console.log(bold(`\n${config.name}: ${live ? live.slice(0, 7) : 'unknown'} → ${sha.slice(0, 7)}`));
  const known = live && run('git', ['cat-file', '-e', `${live}^{commit}`]).code === 0;
  if (live !== sha) console.log('  ' + git('log', '--format=  %h %an  %s', ...(known ? ['-40', `${live}..${sha}`] : ['-1', sha])));
  const unpushed = git('rev-list', '--count', `${base}..${sha}`);
  if (unpushed !== '0') console.log(yellow(`  ${unpushed} commit(s) will be pushed to origin/${config.branch}`));
  if (git('status', '--porcelain')) console.log(yellow('  Uncommitted changes in this folder are NOT part of the release.'));
  if (o['skip-checks']) console.log(red(`  CHECKS SKIPPED: ${o['skip-checks']}`));
  scanSecrets(config, sha, base); // also with --skip-checks
  await confirm('\nCheck and deploy this?', o.yes);

  const started = Date.now();
  if (!o['skip-checks']) { await audit(config, sha); await check(config, sha, o); }
  // Someone may have pushed while the checks ran.
  mustContain(config, sha, fetchBase(config));
  if (unpushed !== '0') { git('push', '--quiet', 'origin', `${sha}:refs/heads/${config.branch}`); console.log(green(`✓ pushed to origin/${config.branch}`)); }

  const vars = { sha };
  await job(config, 'deploy', sha, stagesOf(sha, config.deploy.scripts), { env: fillEnv(config.deploy.env, vars), success: fill(config.deploy.success, vars), lock: true });
  await smoke(config, sha);
  console.log(green(bold(`\n✓ ${config.name} ${sha.slice(0, 7)} is live`)) + dim(` (${took(started)})`));
}

async function status(config) {
  const base = fetchBase(config);
  const live = await deployedSha(config);
  if (!live) return console.log('The server has no record of a finished release.');
  console.log(`live:   ${git('log', '-1', '--format=%h  %s  (%cr)', live)}`);
  const waiting = git('log', '--format=  %h %an  %s', `${live}..${base}`);
  console.log(waiting ? `waiting on origin/${config.branch}:\n  ${waiting}` : green(`origin/${config.branch} is live`));
}

// ── Packages ──
const MANIFEST = { npm: 'package.json', crates: 'Cargo.toml' };
const dirOf = (path) => (path && path !== '.' ? path.replace(/^\.\/|\/+$/g, '') : '');
const quietFileAt = (sha, path) => { const r = run('git', ['show', `${sha}:${path}`]); return r.code ? null : r.out; };

async function isPublished(registry, name, version, cwd) {
  if (registry === 'npm') {
    const r = run('npm', ['view', `${name}@${version}`, 'version', '--json', '--prefer-online'], { cwd, timeout: 60_000 });
    if (r.code === 0) return r.out.trim() !== '';
    return /E404/.test(r.out + r.err) ? false : stop(`could not ask npm about ${name}:\n${(r.err || r.out).trim().slice(-600)}`);
  }
  const r = await fetch(`https://index.crates.io/${crateIndexPath(name)}`, { signal: AbortSignal.timeout(30_000), cache: 'no-store' }).catch((e) => stop(`could not reach crates.io: ${e.message}`));
  if ([404, 410, 451].includes(r.status)) return false;
  if (!r.ok) stop(`crates.io answered ${r.status}`);
  return (await r.text()).split('\n').filter(Boolean).some((l) => JSON.parse(l).vers.split('+')[0] === version.split('+')[0]);
}

function mustBeLoggedIn(registry, cwd) {
  if (registry === 'npm') {
    const r = run('npm', ['whoami'], { cwd, timeout: 60_000 });
    if (r.code) stop(`you are not logged in to npm; run "npm login":\n${r.err.trim().slice(-400)}`);
    return;
  }
  const home = process.env.CARGO_HOME ?? join(homedir(), '.cargo');
  if (!process.env.CARGO_REGISTRY_TOKEN && !['credentials.toml', 'credentials'].some((f) => existsSync(join(home, f)))) stop('you are not logged in to crates.io; run "cargo login"');
}

/** A clean copy of a commit; cleanup() removes it. */
function cleanCopy(config, sha, what) {
  const dir = join(CACHE, 'work', `${config.name}-${what}-${process.pid}`);
  cleanups.push(() => { run('git', ['worktree', 'remove', '--force', dir]); rmSync(dir, { recursive: true, force: true }); });
  git('worktree', 'add', '--detach', '--quiet', dir, sha);
  return dir;
}

/** The commit that raises the version, made in a clean copy: your branch moves only once it is pushed. */
async function versionCommit(config, sha, { registry, path, name, version, tag }) {
  const dir = cleanCopy(config, sha, 'version');
  const edit = (file, change) => { const f = join(dir, file); if (existsSync(f)) { const text = change(readFileSync(f, 'utf8')); if (text !== null) writeFileSync(f, text); } };
  edit(join(path, MANIFEST[registry]), (t) => (registry === 'npm' ? setNpmVersion : setCargoVersion)(t, version));
  for (const at of new Set(['', path])) {
    const inside = at === path ? '' : path;
    if (registry === 'npm') edit(join(at, 'package-lock.json'), (t) => setNpmLockVersion(t, inside, version));
    else edit(join(at, 'Cargo.lock'), (t) => setCargoLockVersion(t, name, version));
  }
  edit(join(path, 'CHANGELOG.md'), (t) => releaseChangelog(t, version, new Date().toISOString().slice(0, 10)));
  must('git', ['commit', '--quiet', '--all', '--no-verify', '-m', `Release ${tag}`], { cwd: dir });
  const made = must('git', ['rev-parse', 'HEAD'], { cwd: dir });
  await cleanup();
  return made;
}

async function publish(config, head, bump, o) {
  const p = config.publish ?? stop('no "publish" section in the config');
  const { registry } = p;
  const path = dirOf(p.path);
  const text = fileAt(head, join(path, MANIFEST[registry]));
  const pkg = registry === 'npm' ? npmPackage(text) : cargoPackage(text);
  if (!pkg?.name) stop(`${join(path, MANIFEST[registry])} has no package name`);
  if (!pkg.version) stop(`${join(path, MANIFEST[registry])} has no version of its own; ship cannot publish a version that comes from the workspace`);
  if (pkg.private) stop(`${pkg.name} is marked private in ${MANIFEST[registry]}`);
  const pnpm = registry === 'npm' && [path, ''].some((d) => quietFileAt(head, join(d, 'pnpm-lock.yaml')) !== null);
  if (pkg.workspaceDeps && !pnpm) stop('"workspace:" and "catalog:" dependencies can only be published with pnpm');
  let version;
  try { version = bump ? nextVersion(pkg.version, bump) : pkg.version; } catch (e) { stop(e.message); }
  if (bump && version === pkg.version) stop(`${pkg.name} is already at ${version}; run "ship publish" to publish it as it is`);
  const tag = (p.tag ?? 'v{version}').replace('{version}', version);

  const base = fetchBase(config);
  const remoteTag = git('ls-remote', '--tags', 'origin', `refs/tags/${tag}`, `refs/tags/${tag}^{}`).split('\n').filter(Boolean).at(-1)?.split('\t')[0];
  // A release that was pushed but not published is picked up again.
  const resume = !bump && remoteTag === head;
  if (remoteTag && !resume) stop(`the tag ${tag} already exists on origin${bump ? '' : `, on ${remoteTag.slice(0, 7)}. Check out that commit to publish it, or raise the version: ship publish patch`}`);
  if (!resume) {
    mustContain(config, head, base);
    if (run('git', ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`]).code === 0) stop(`the tag ${tag} exists here but not on origin; delete it with "git tag -d ${tag}" if it is a leftover`);
  }
  if (await isPublished(registry, pkg.name, version, resolve(path || '.'))) stop(`${pkg.name} ${version} is already published${bump ? '' : '. Raise the version: ship publish patch|minor|major'}`);
  if (!o.dryRun) mustBeLoggedIn(registry, resolve(path || '.'));

  const last = run('git', ['describe', '--tags', '--abbrev=0', '--match', (p.tag ?? 'v{version}').replace('{version}', '*'), resume ? `${head}~1` : head]);
  const log = git('log', '--no-merges', '--format=- %s', '-50', last.code ? head : `${last.out.trim()}..${head}`);
  const sha = bump ? await versionCommit(config, head, { registry, path, name: pkg.name, version, tag }) : head;
  const notes = changelogNotes(quietFileAt(sha, join(path, 'CHANGELOG.md')) ?? '', version) || log || `No changes since ${last.out.trim()}.`;

  console.log(bold(`\n${pkg.name}: ${bump ? `${pkg.version} → ` : ''}${version} on ${registry === 'npm' ? 'npm' : 'crates.io'}`));
  console.log(notes.split('\n').slice(0, 40).map((l) => `  ${l}`).join('\n'));
  if (!resume) console.log(yellow(`  ${git('rev-list', '--count', `${base}..${sha}`)} commit(s) and the tag ${tag} will be pushed to origin/${config.branch}`));
  if (git('status', '--porcelain')) console.log(yellow('  Uncommitted changes in this folder are NOT part of the release.'));
  if (!resume) scanSecrets(config, sha, base);
  if (!o.dryRun) await confirm('\nCheck and publish this? A published version cannot be replaced.', o.yes);

  const started = Date.now();
  await audit(config, sha);
  await check(config, sha, o);

  const dir = cleanCopy(config, sha, 'publish');
  const cwd = join(dir, path);
  const step = (cmd, args) => { console.log(dim(`$ ${cmd} ${args.join(' ')}`)); return spawnSync(cmd, args, { cwd, stdio: 'inherit' }).status; };
  for (const line of p.build ?? []) if (step('bash', ['-euo', 'pipefail', '-c', line])) stop('the build failed; nothing was pushed or published');
  const [cmd, args] = registry === 'crates' ? ['cargo', ['publish', ...(existsSync(join(dir, 'Cargo.lock')) || existsSync(join(cwd, 'Cargo.lock')) ? ['--locked'] : [])]]
    : [pnpm ? 'pnpm' : 'npm', ['publish', ...(pnpm ? ['--no-git-checks'] : []), ...(p.access ? ['--access', p.access] : []), ...(isPrerelease(version) ? ['--tag', 'next'] : [])]];
  if (step(cmd, [...args, '--dry-run'])) stop('the rehearsal failed; nothing was pushed or published');
  if (o.dryRun) return console.log(green(`\n✓ ${pkg.name} ${version} could be published`) + dim(' (dry run: nothing was pushed or published)'));

  if (!resume) {
    mustContain(config, sha, fetchBase(config)); // someone may have pushed while the checks ran
    git('tag', '-a', tag, '-m', `${pkg.name} ${version}`, sha);
    const pushed = run('git', ['push', '--quiet', '--atomic', 'origin', `${sha}:refs/heads/${config.branch}`, `refs/tags/${tag}`]);
    if (pushed.code) { run('git', ['tag', '-d', tag]); stop(`the push failed; nothing was published:\n${pushed.err.trim()}`); }
    console.log(green(`✓ pushed ${tag} to origin/${config.branch}`));
    if (bump && run('git', ['merge', '--ff-only', '--quiet', sha]).code) console.log(yellow(`! your branch could not be moved to the release commit; run "git pull"`));
  }
  if (step(cmd, args) && !(await isPublished(registry, pkg.name, version, cwd)))
    stop(`${tag} is pushed, but ${pkg.name} ${version} is NOT published. Fix the cause, then run "ship publish" on ${sha.slice(0, 7)} to finish.`);
  console.log(green(`✓ published ${pkg.name} ${version}`));

  if (p.githubRelease) {
    const r = spawnSync('gh', ['release', 'create', tag, '--verify-tag', '--title', tag, '--notes-file', '-', ...(isPrerelease(version) ? ['--prerelease'] : [])], { input: notes, encoding: 'utf8' });
    if (r.status === 0) console.log(green(`✓ GitHub release ${r.stdout.trim()}`));
    else console.log(yellow(`! the GitHub release was not created (${(r.error?.message ?? r.stderr).trim()}). To create it: gh release create ${tag} --verify-tag --generate-notes`));
  }
  console.log(green(bold(`\n✓ ${pkg.name} ${version} is out`)) + dim(` (${took(started)})`));
}

function init(o) {
  if (existsSync(CONFIG)) stop(`${CONFIG} already exists`);
  const found = detect((f) => (existsSync(f) ? readFileSync(f, 'utf8') : null), basename(process.cwd()));
  if (!found) {
    if (o.package) stop('no package.json or Cargo.toml here');
    writeFileSync(CONFIG, readFileSync(join(HERE, 'template.config.mjs')));
    return console.log(`Wrote ${CONFIG}. Fill it in, commit it, then run "ship check".`);
  }
  const files = { [CONFIG]: configText(found, { pkg: o.package }) };
  if (!o.package) {
    const origin = run('git', ['remote', 'get-url', 'origin']);
    for (const f of ['deploy.sh', 'rollback.sh'])
      files[`ops/ship/${f}`] = scriptText(readFileSync(join(HERE, 'templates', f), 'utf8'), found, origin.code ? 'https://github.com/you/your-project.git' : origin.out.trim());
  }
  for (const f of Object.keys(files)) if (existsSync(f)) stop(`${f} already exists`);
  for (const [f, text] of Object.entries(files)) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text, { mode: f.endsWith('.sh') ? 0o755 : 0o644 }); }
  console.log(`Found a ${found.kind === 'rust' ? 'Rust' : 'Node.js'} project. Wrote ${Object.keys(files).join(', ')}.`);
  console.log(o.package ? 'Look it over, commit it, then try "ship publish --dry-run".'
    : 'Set the server in the config and check the settings at the top of ops/ship/deploy.sh. Commit the files, then run "ship check".');
}

function parseArgs(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => argv[++i] ?? stop(`${a} needs a value`);
    if (a === '-y' || a === '--yes') o.yes = true;
    else if (a === '--fresh') o.fresh = true;
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--package') o.package = true;
    else if (a === '--only') o.only = value().split(',');
    else if (a === '--skip-checks') o['skip-checks'] = value();
    else if (a === '-h' || a === '--help') o.help = true;
    else if (a.startsWith('-')) stop(`unknown option ${a}\n\n${HELP}`);
    else o._.push(a);
  }
  return o;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const commands = ['check', 'security', 'status', 'follow', 'smoke', 'rollback', 'publish', 'init', 'help'];
  const command = commands.includes(o._[0]) ? o._.shift() : 'release';
  if (o.help || command === 'help') return console.log(HELP);
  if (o._.length > 1) stop(`too many arguments\n\n${HELP}`);
  // An option that does not apply must never fall through to a real release.
  const allowed = { only: ['check'], fresh: ['check', 'release'], dryRun: ['rollback', 'publish'], yes: ['release', 'rollback', 'publish'], package: ['init'], 'skip-checks': ['release'] };
  for (const [k, where] of Object.entries(allowed)) if (o[k] && !where.includes(command))
    stop(`--${k === 'dryRun' ? 'dry-run' : k} does not work with ${command === 'release' ? 'a release' : `"ship ${command}"`}`);
  process.chdir(git('rev-parse', '--show-toplevel'));
  if (command === 'init') return init(o);
  const bump = command === 'publish' ? o._.shift() : undefined;
  const parsed = run('git', ['rev-parse', '--verify', '--quiet', `${o._[0] ?? 'HEAD'}^{commit}`]);
  if (parsed.code) stop(`"${o._[0]}" is not a command or a commit\n\n${HELP}`);
  const sha = parsed.out.trim();
  const config = await loadConfig(sha);
  if (command === 'publish') return publish(config, sha, bump, o);
  if (!config.deploy && !['check', 'security'].includes(command)) stop('this project has no server in its config. Did you mean "ship publish"?');
  if (command === 'release') return release(config, sha, o);
  if (command === 'check') {
    if (!o.only) { // the commits that are not on origin yet, as far as this clone knows
      const known = run('git', ['merge-base', `refs/remotes/origin/${config.branch}`, sha]);
      scanSecrets(config, sha, known.code === 0 ? known.out.trim() : undefined);
      await audit(config, sha);
    }
    return check(config, sha, o);
  }
  if (command === 'security') { scanSecrets(config, sha); return audit(config, sha); }
  if (command === 'status') return status(config);
  if (command === 'smoke') return smoke(config, sha);
  if (command === 'follow') {
    if (!existsSync(lastFile(config))) stop('no deploy was started from this machine');
    const j = JSON.parse(readFileSync(lastFile(config), 'utf8'));
    await follow(config, j);
    return console.log(green(`✓ ${j.kind} ${j.sha.slice(0, 7)} finished`));
  }
  if (!config.rollback) stop('no rollback script configured');
  if (!o.dryRun) await confirm(`Put the previous ${config.name} release back?`, o.yes);
  await job(config, 'rollback', sha, stagesOf(sha, [config.rollback], o.dryRun ? ['--dry-run'] : []), { lock: !o.dryRun });
  if (!o.dryRun) await smoke(config, sha);
}

main().then(cleanup, async (e) => {
  await cleanup();
  console.error(red(e instanceof Stop ? `\n✗ ${e.message}` : `\n${e.stack}`));
  process.exitCode = 1;
});
