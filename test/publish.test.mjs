import assert from 'node:assert/strict';
import test from 'node:test';
import { validateConfig } from '../lib.mjs';
import { cargoPackage, changelogNotes, crateIndexPath, isPrerelease, nextVersion, npmPackage, releaseChangelog, setCargoLockVersion, setCargoVersion, setNpmLockVersion, setNpmVersion } from '../publish.mjs';

test('versions', () => {
  const next = (...a) => nextVersion(...a);
  assert.deepEqual([next('1.2.3', 'patch'), next('1.2.3', 'minor'), next('1.2.3', 'major')], ['1.2.4', '1.3.0', '2.0.0']);
  assert.deepEqual([next('1.2.0-rc.1', 'patch'), next('1.2.0-rc.1', 'minor'), next('1.2.1-rc.1', 'minor'), next('2.0.0-rc.1', 'major')], ['1.2.0', '1.2.0', '1.3.0', '2.0.0']);
  assert.equal(next('1.2.3', '2.0.0-beta.1'), '2.0.0-beta.1');
  assert.throws(() => next('1.2.3', 'v2'), /not patch, minor, major/);
  assert.ok(isPrerelease('1.0.0-rc.1') && !isPrerelease('1.0.0'));
});

test('package.json: only the top-level version changes', () => {
  const text = '{\n  "config": { "version": "9" },\n  "version": "1.0.0",\n  "dependencies": { "a": "workspace:*" }\n}\n';
  assert.equal(setNpmVersion(text, '1.1.0'), text.replace('"1.0.0"', '"1.1.0"'));
  assert.equal(npmPackage(text).workspaceDeps, true);
  const lock = JSON.stringify({ version: '1.0.0', packages: { '': { version: '1.0.0' }, 'packages/a': { version: '1.0.0' }, 'node_modules/b': { version: '1.0.0' } } }, null, '\t') + '\n';
  assert.equal(setNpmLockVersion(lock, '', '1.1.0').match(/1\.1\.0/g).length, 2);
  const one = setNpmLockVersion(lock, 'packages/a', '1.1.0');
  assert.deepEqual([JSON.parse(one).version, JSON.parse(one).packages['packages/a'].version, one.includes('\n\t"')], ['1.0.0', '1.1.0', true]);
});

test('Cargo.toml and Cargo.lock: only this package changes', () => {
  const toml = '[workspace]\nmembers = []\n\n[package]\nname = "app"\nversion = "0.1.0" # keep\nedition = "2021"\n\n[dependencies]\nserde = { version = "0.1.0" }\n\n[dependencies.x]\nversion = "0.1.0"\n';
  assert.equal(setCargoVersion(toml, '0.2.0'), toml.replace('version = "0.1.0" #', 'version = "0.2.0" #'));
  assert.deepEqual(cargoPackage(toml), { name: 'app', version: '0.1.0', private: false });
  assert.equal(cargoPackage('[package]\nname = "a"\nversion.workspace = true\npublish = false').version, null);
  assert.equal(cargoPackage('[package]\nname = "a"\npublish = false').private, true);
  assert.equal(cargoPackage('[workspace]\n'), null);
  const entry = (n, extra = '') => `[[package]]\nname = "${n}"\nversion = "0.1.0"\n${extra}`;
  const lock = `version = 4\n\n${entry('aaa', 'source = "registry"\n')}\n${entry('app', 'dependencies = [\n "aaa",\n]\n')}\n${entry('app', 'source = "registry"\n')}\n${entry('zzz')}`;
  const edited = setCargoLockVersion(lock, 'app', '0.2.0');
  assert.equal(edited, lock.replace('name = "app"\nversion = "0.1.0"', 'name = "app"\nversion = "0.2.0"'));
  assert.equal(setCargoLockVersion(lock, 'zzz', '0.2.0'), lock.replace('name = "zzz"\nversion = "0.1.0"', 'name = "zzz"\nversion = "0.2.0"'));
});

test('changelog', () => {
  const text = '# Changelog\n\n## [Unreleased]\n\n### Added\n\n- New.\n\n## 1.0.0 - 2026-01-01\n\n- First.\n';
  const out = releaseChangelog(text, '1.1.0', '2026-02-02');
  assert.match(out, /## \[Unreleased\]\n\n## 1\.1\.0 - 2026-02-02\n\n### Added/);
  assert.equal(changelogNotes(out, '1.1.0'), '### Added\n\n- New.');
  assert.equal(changelogNotes(out, '1.0.0'), '- First.');
  assert.equal(changelogNotes(out, '1.0'), '');
  assert.equal(releaseChangelog('# Changelog\n', '1.1.0', 'x'), null);
});

test('crates.io index paths', () => assert.deepEqual(['a', 'ab', 'abc', 'Cargo'].map(crateIndexPath), ['1/a', '2/ab', '3/a/abc', 'ca/rg/cargo']));

test('a package needs no server, a service still does', () => {
  const base = { name: 'x', check: { lanes: { a: { run: ['true'] } } } };
  assert.ok(validateConfig({ ...base, publish: { registry: 'npm' } }));
  assert.throws(() => validateConfig(base), /target\.type[\s\S]*deploy\.scripts/);
  assert.throws(() => validateConfig({ ...base, publish: { registry: 'pypi', path: '../x', tag: 'v' } }), /registry[\s\S]*path[\s\S]*tag/);
  assert.throws(() => validateConfig({ ...base, publish: { registry: 'npm' }, target: { type: 'ssh', host: 'h' } }), /deploy\.scripts/);
});
