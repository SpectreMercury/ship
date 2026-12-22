import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ship = fileURLToPath(new URL('../ship.mjs', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [ship, ...args], { encoding: 'utf8', cwd: fileURLToPath(new URL('..', import.meta.url)) });

test('options that do not apply are refused before anything happens', () => {
  for (const args of [['--dry-run'], ['--only', 'lint'], ['check', '--skip-checks', 'x'], ['status', '--yes'], ['--nope']]) {
    const r = run(...args);
    assert.equal(r.status, 1, args.join(' '));
    assert.match(r.stderr, /does not work with|unknown option/, args.join(' '));
  }
});
