// The whole `ship publish` against a tiny npm registry on this machine, with the real npm.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ship = fileURLToPath(new URL('../ship.mjs', import.meta.url));

test('publish: rehearse, push, publish, and finish a release that failed half-way', async (t) => {
  const published = {}; const tags = {};
  let broken = false;
  const server = createServer(async (q, s) => {
    const send = (code, o) => { s.writeHead(code, { 'content-type': 'application/json' }); s.end(JSON.stringify(o)); };
    let body = '';
    for await (const c of q) body += c;
    if (q.url.startsWith('/-/whoami')) return q.headers.authorization ? send(200, { username: 't' }) : send(401, {});
    if (q.method === 'PUT') {
      if (broken) return send(400, { error: 'broken' });
      const d = JSON.parse(body);
      Object.assign(published, d.versions); Object.assign(tags, d['dist-tags']);
      return send(201, { ok: true });
    }
    return Object.keys(published).length ? send(200, { name: 'demo', versions: published, 'dist-tags': tags }) : send(404, {});
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  t.after(() => server.close());
  const { port } = server.address();

  const dir = mkdtempSync(join(tmpdir(), 'ship-pub-'));
  const work = join(dir, 'work');
  const git = (...a) => { const r = spawnSync('git', a, { cwd: existsSync(work) ? work : dir, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const run = async (...args) => {
    const child = spawn(process.execPath, [ship, 'publish', ...args], { cwd: work, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, SHIP_CACHE: join(dir, 'cache'), NPM_CONFIG_USERCONFIG: join(dir, 'npmrc'), NPM_CONFIG_CACHE: join(dir, 'npm') } });
    let out = '';
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
    return { code: (await once(child, 'close'))[0], out };
  };
  const login = (yes) => writeFileSync(join(dir, 'npmrc'), `registry=http://127.0.0.1:${port}/\n${yes ? `//127.0.0.1:${port}/:_authToken=x\n` : ''}`);

  git('init', '-q', '--bare', 'origin.git');
  git('init', '-q', '-b', 'main', 'work');
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@t'], ['commit.gpgsign', 'false'], ['tag.gpgsign', 'false']]) git('config', k, v);
  git('remote', 'add', 'origin', join(dir, 'origin.git'));
  writeFileSync(join(work, 'package.json'), '{\n  "name": "demo",\n  "version": "0.1.0"\n}\n');
  writeFileSync(join(work, 'CHANGELOG.md'), '# Changelog\n\n## Unreleased\n\n- Something new.\n');
  writeFileSync(join(work, 'ship.config.mjs'), "export default { name: 'demo', check: { lanes: { a: { run: ['true'] } } }, publish: { registry: 'npm' } };\n");
  git('add', '.'); git('commit', '-qm', 'first'); git('push', '-q', 'origin', 'main');
  const first = git('rev-parse', 'HEAD');
  const onOrigin = () => git('ls-remote', 'origin').split('\n').map((l) => l.split('\t')[1]).filter((r) => r !== 'HEAD');

  login(false);
  let r = await run('-y');
  assert.equal(r.code, 1); assert.match(r.out, /not logged in/);
  login(true);
  r = await run('minor', '--dry-run');
  assert.equal(r.code, 0, r.out); assert.match(r.out, /could be published/);
  assert.deepEqual([git('rev-parse', 'HEAD'), onOrigin(), published], [first, ['refs/heads/main'], {}]);

  broken = true;
  r = await run('minor', '-y');
  assert.equal(r.code, 1); assert.match(r.out, /v0\.2\.0 is pushed, but demo 0\.2\.0 is NOT published/);
  assert.ok(onOrigin().includes('refs/tags/v0.2.0'));
  assert.equal(JSON.parse(readFileSync(join(work, 'package.json'), 'utf8')).version, '0.2.0');
  broken = false;
  r = await run('-y');
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(Object.keys(published), ['0.2.0']);

  r = await run('-y');
  assert.equal(r.code, 1); assert.match(r.out, /already published/);
  r = await run('1.0.0-rc.1', '-y');
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(tags, { latest: '0.2.0', next: '1.0.0-rc.1' });
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(git('worktree', 'list').split('\n').length, 1);
});
