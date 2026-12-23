import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { isLockfile, scanDiff, scanLine } from '../security.mjs';

// Put together at run time, so this file does not trip secret scanners itself.
const AWS = 'AKIA' + 'Q3EGRT5YHJ2KLMN7';
const GITHUB = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';

test('known formats block, look-alikes warn, ordinary code passes', () => {
  for (const s of [AWS, GITHUB, '-----BEGIN ' + 'OPENSSH PRIVATE KEY-----', 'sk-ant-' + 'api03-abcdefghijklmnopqrstuvwxyz0123456789'])
    assert.equal(scanLine(`x = "${s}"`)?.block, true, s.slice(0, 8));
  assert.equal(scanLine('const apiKey = "' + 'q8Zk2Lw9Xv4Rt7Yb1Nc6Mf3P"').block, false);
  for (const s of ['const token = await getSessionTokenFromRequest(req)', 'password: process.env.DATABASE_PASSWORD_PRODUCTION', 'API_KEY=your_api_key_goes_here_123',
    'the AKIA prefix', 'cacheTokens5m = cacheWriteTokensForTtl5m2x(usage)', 'tokenAddress: "0x' + '833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"', `x = "${AWS}" // ship:allow-secret`]) assert.equal(scanLine(s), null, s);
});

test('diffs: right file and line, only added lines, ignored paths', () => {
  const diff = `diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -4 +4,2 @@\n-${AWS}\n+ok\n+${GITHUB}\ndiff --git a/.env b/.env\nnew file mode 100644\nindex 0..1\n`;
  assert.deepEqual(scanDiff(diff).map((f) => [f.file, f.line]), [['a.js', 5], ['.env', 0]]);
  assert.deepEqual(scanDiff(diff, ['a.js', '.env']), []);
  assert.equal(scanDiff(diff, ['a']).length, 2);
  assert.deepEqual(scanDiff('diff --git a/.env.example b/.env.example\nnew file mode 100644\n'), []);
  const guess = (f) => scanDiff(`diff --git a/${f} b/${f}\n+++ b/${f}\n@@ -0,0 +1 @@\n+apiKey = "${'q8Zk2Lw9Xv4Rt7' + 'Yb1Nc6Mf3P'}"\n`).length;
  assert.deepEqual(['src/a.js', 'src/a.test.js', '.env.example', 'src/latest.js'].map(guess), [1, 0, 0, 1]);
  assert.ok(!JSON.stringify(scanDiff(diff)).includes(GITHUB));
});

test('lock files', () => {
  assert.ok(isLockfile('pnpm-lock.yaml') && isLockfile('apps/api/go.mod'));
  assert.ok(!isLockfile('node_modules/x/yarn.lock') && !isLockfile('my-go.mod'));
});

test('ship check stops on a secret that a later commit removed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ship-sec-'));
  const git = (...a) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
  const commit = (text) => { writeFileSync(join(dir, 'a.txt'), text); git('add', '.'); git('commit', '-qm', 'x'); };
  git('init', '-q');
  writeFileSync(join(dir, 'ship.config.mjs'), `export default { name: 'sec-test', check: { lanes: { a: { run: ['echo ran'] } } }, target: { type: 'ssh', host: 'nowhere.invalid' }, deploy: { scripts: ['d'], success: 'ok' } };`);
  commit('clean');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  commit(AWS);
  commit('clean again');
  const ship = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('../ship.mjs', import.meta.url)), ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, SHIP_CACHE: join(dir, '.cache') } });
  const bad = ship('check');
  assert.equal(bad.status, 1, bad.stdout);
  assert.match(bad.stdout, /a\.txt:1: AWS access key/);
  assert.ok(!(bad.stdout + bad.stderr).includes(AWS));
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const good = ship('check');
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.stdout, /all checks passed/);
});
