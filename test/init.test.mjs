import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { detect } from '../init.mjs';
import { validateConfig } from '../lib.mjs';

const ship = fileURLToPath(new URL('../ship.mjs', import.meta.url));
const from = (files) => detect((f) => files[f] ?? null, 'Folder 1');

test('detect', () => {
  const p = from({ 'package.json': '{"name":"@me/My_App","scripts":{"test":"echo no test specified","build":"tsc","start":"node ."}}', 'pnpm-lock.yaml': '' });
  assert.deepEqual([p.name, Object.keys(p.lanes), p.start], ['my-app', ['build'], 'env NODE_ENV=production pnpm run start']);
  assert.deepEqual(p.build, ['pnpm install --frozen-lockfile', 'pnpm run build']);
  const r = from({ 'Cargo.toml': '[package]\nname = "api"\nversion = "0.1.0"\n\n[[bin]]\npath = "x.rs"\nname = "server"\n', 'Cargo.lock': '' });
  assert.deepEqual([r.kind, r.name, r.start, r.lanes.test], ['rust', 'api', './bin/server', ['cargo test --workspace --locked']]);
  assert.equal(from({ 'Cargo.toml': '[workspace]\n' }).name, 'folder-1');
  assert.equal(from({}), null);
});

test('ship init writes a valid config and scripts, and never overwrites', async () => {
  for (const [file, text] of [['package.json', `{"name":"it's","scripts":{"test":"node --test"}}`], ['Cargo.toml', '[package]\nname = "api"\nversion = "0.1.0"\n']]) for (const args of [[], ['--package']]) {
    const dir = mkdtempSync(join(tmpdir(), 'ship-init-'));
    const run = (cmd, ...a) => spawnSync(cmd, a, { cwd: dir, encoding: 'utf8' });
    run('git', 'init', '-q');
    run('git', 'remote', 'add', 'origin', "https://example.com/it's.git");
    writeFileSync(join(dir, file), text);
    const r = run(process.execPath, ship, 'init', ...args);
    assert.equal(r.status, 0, r.stderr);
    const config = (await import(pathToFileURL(join(dir, 'ship.config.mjs')).href)).default;
    assert.ok(validateConfig(config));
    assert.equal(Boolean(config.publish), args.length === 1);
    if (!args.length) {
      for (const s of ['deploy', 'rollback']) assert.equal(run('bash', '-n', `ops/ship/${s}.sh`).status, 0);
      const head = readFileSync(join(dir, 'ops/ship/deploy.sh'), 'utf8').split('\nROOT=')[0];
      assert.doesNotMatch(head, /@[A-Z_]+@/);
      assert.equal(run('bash', '-c', `${head}\necho "$REPO"`).stdout, "https://example.com/it's.git\n");
    }
    assert.match(run(process.execPath, ship, 'init').stderr, /already exists/);
  }
});
