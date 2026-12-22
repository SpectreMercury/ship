import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { bundle, fill, parsePoll, sq, sshCommand, validateConfig } from '../lib.mjs';

test('fill replaces placeholders, keeps shell variables and rejects typos', () => {
  assert.equal(fill('p={pg.port} ${HOME} {sha}', { 'pg.port': '5', sha: 'abc' }), 'p=5 ${HOME} abc');
  assert.throws(() => fill('{nope}', {}), /unknown placeholder/);
});

test('sq survives a real shell', () => {
  const nasty = `a'b "c" $HOME \`id\` \\ \n x`;
  assert.equal(execFileSync('bash', ['-c', `printf %s ${sq(nasty)}`], { encoding: 'utf8' }), nasty);
});

function runBundle(stages, env) {
  const dir = mkdtempSync(join(tmpdir(), "ship te'st-"));
  writeFileSync(join(dir, 'run.sh'), bundle({ dir, stages, env }));
  const r = spawnSync('bash', [join(dir, 'run.sh')], { encoding: 'utf8' });
  return { ...r, exit: readFileSync(join(dir, 'exit'), 'utf8').trim() };
}

test('bundle runs stages in order with env and arguments', () => {
  const r = runBundle([{ name: 'one', text: 'echo "1 $SHA"\n' }, { name: 'two', text: 'echo "2 $1"\n', args: ['--dry-run'] }], { SHA: "x'y" });
  assert.equal(r.stdout, "▶ one\n1 x'y\n▶ two\n2 --dry-run\n");
  assert.equal(r.exit, '0');
});

test('bundle stops at the first failing stage and records its code', () => {
  const r = runBundle([{ name: 'one', text: 'exit 7\n' }, { name: 'two', text: 'echo never\n' }]);
  assert.equal(r.exit, '7');
  assert.equal(r.status, 7);
  assert.doesNotMatch(r.stdout, /never|two/);
});

test('parsePoll reads state and rejects a cut-off reply', () => {
  assert.deepEqual(parsePoll('hi\n\n@@ship 3 running\n'), { text: 'hi\n', offset: 3, state: 'running' });
  assert.equal(parsePoll('\n@@ship 9 0\n').state, '0');
  assert.equal(parsePoll('hi\n@@ship 3 run'), null);
  assert.equal(parsePoll(''), null);
});

test('config mistakes are listed together', () => {
  assert.throws(() => validateConfig({ name: 'Bad Name', target: { type: 'gcloud' } }), (e) =>
    ['name', 'check.lanes', 'target.instance', 'deploy.scripts', 'deploy.success'].every((k) => e.message.includes(k)));
});

test('ssh and gcloud targets', () => {
  assert.equal(sshCommand({ type: 'ssh', host: 'a@b', sudo: false }, 'ls')[1].at(-1), 'ls');
  assert.ok(sshCommand({ type: 'gcloud', instance: 'i', zone: 'z', project: 'p' }, 'ls')[1].includes('--tunnel-through-iap'));
});
