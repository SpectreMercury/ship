// Versions, manifests and changelogs. Pure: no processes, no network. Tested in test/publish.test.mjs.
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;
export const isPrerelease = (v) => Boolean(SEMVER.exec(v)?.[4]);

/** `how` is major, minor, patch or a full version. From a pre-release, the bump finishes it: 1.2.0-rc.1 → 1.2.0. */
export function nextVersion(current, how) {
  if (SEMVER.test(how)) return how;
  const m = SEMVER.exec(current);
  if (!m) throw new Error(`"${current}" is not a version`);
  const [major, minor, patch] = m.slice(1, 4).map(Number);
  const pre = Boolean(m[4]);
  if (how === 'major') return pre && !minor && !patch ? `${major}.0.0` : `${major + 1}.0.0`;
  if (how === 'minor') return pre && !patch ? `${major}.${minor}.0` : `${major}.${minor + 1}.0`;
  if (how === 'patch') return pre ? `${major}.${minor}.${patch}` : `${major}.${minor}.${patch + 1}`;
  throw new Error(`"${how}" is not patch, minor, major or a version such as 1.2.3`);
}

const inPackage = (toml) => /^[ \t]*\[package\][ \t]*(?:#.*)?$[\s\S]*?(?=^[ \t]*\[|(?![\s\S]))/m.exec(toml);
/** Name and version in Cargo.toml. The version is null when it comes from the workspace. */
export function cargoPackage(toml) {
  const part = inPackage(toml)?.[0];
  if (!part) return null;
  const get = (k) => new RegExp(`^[ \\t]*${k}[ \\t]*=[ \\t]*"([^"]*)"`, 'm').exec(part)?.[1] ?? null;
  return { name: get('name'), version: get('version'), private: /^[ \t]*publish[ \t]*=[ \t]*(?:false|\[\s*\])/m.test(part) };
}
export function npmPackage(text) {
  const p = JSON.parse(text);
  const deps = { ...p.dependencies, ...p.peerDependencies, ...p.optionalDependencies };
  return { name: p.name ?? null, version: p.version ?? null, private: p.private === true, workspaceDeps: Object.values(deps).some((v) => /^(?:workspace|catalog):/.test(v)) };
}

/** Set the version and leave the rest of the file as it is. */
export function setCargoVersion(toml, version) {
  const part = inPackage(toml);
  const edited = part[0].replace(/^([ \t]*version[ \t]*=[ \t]*")[^"]*"/m, (_, a) => `${a}${version}"`);
  return toml.slice(0, part.index) + edited + toml.slice(part.index + part[0].length);
}
export function setCargoLockVersion(lock, name, version) {
  return lock.replace(/^\[\[package\]\]\n(?:(?!\n\[\[package\]\])[\s\S])*?(?=\n\n|\n*$(?![\s\S]))/gm, (entry) =>
    (entry.includes(`\nname = "${name}"\n`) && !/^source = /m.test(entry) ? entry.replace(/^version = ".*"$/m, `version = "${version}"`) : entry));
}
export function setNpmVersion(text, version) {
  const old = JSON.parse(text).version;
  // The top-level key is the one whose replacement changes only the top level.
  for (const m of text.matchAll(/"version"(\s*:\s*)"[^"]*"/g)) {
    const edited = `${text.slice(0, m.index)}"version"${m[1]}"${version}"${text.slice(m.index + m[0].length)}`;
    if (JSON.parse(edited).version !== old || version === old) return edited;
  }
  throw new Error('package.json has no version');
}
/** `path` is the package's folder seen from the lock file, '' for the same one. */
export function setNpmLockVersion(text, path, version) {
  const lock = JSON.parse(text);
  if (!path && lock.version) lock.version = version;
  if (lock.packages?.[path]?.version) lock.packages[path].version = version;
  return JSON.stringify(lock, null, /^\{\r?\n([ \t]+)/.exec(text)?.[1] ?? 2) + (text.endsWith('\n') ? '\n' : '');
}

const HEADING = /^##[ \t]+\[?unreleased\]?[ \t]*$/im;
const section = (text, from) => { const rest = text.slice(from); const end = /^(?:##[ \t]|\[[^\]]+\]:)/m.exec(rest); return rest.slice(0, end?.index).trim(); };
/** Move what is under "Unreleased" to a heading of its own. Null when there is no such heading. */
export function releaseChangelog(text, version, date) {
  const m = HEADING.exec(text);
  if (!m) return null;
  const end = m.index + m[0].length;
  return `${text.slice(0, end)}\n\n## ${version} - ${date}${text.slice(end)}`;
}
/** The notes of one version, or ''. */
export function changelogNotes(text, version) {
  const m = new RegExp(`^##[ \\t]+\\[?v?${version.replace(/[.+]/g, '\\$&')}\\]?(?:[ \\t(].*)?$`, 'm').exec(text);
  return m ? section(text, m.index + m[0].length) : '';
}

/** Where the crates.io index keeps a crate. */
export function crateIndexPath(name) {
  const n = name.toLowerCase();
  return n.length <= 2 ? `${n.length}/${n}` : n.length === 3 ? `3/${n[0]}/${n}` : `${n.slice(0, 2)}/${n.slice(2, 4)}/${n}`;
}

export function publishErrors(p) {
  const bad = [];
  if (!['npm', 'crates'].includes(p.registry)) bad.push('publish.registry: "npm" or "crates"');
  if (p.path !== undefined && (typeof p.path !== 'string' || /^\/|(?:^|\/)\.\.(?:\/|$)/.test(p.path))) bad.push('publish.path: a folder inside the repository');
  if (p.build !== undefined && !Array.isArray(p.build)) bad.push('publish.build: a list of commands');
  if (![undefined, 'public', 'restricted'].includes(p.access)) bad.push('publish.access: "public" or "restricted"');
  if (p.tag !== undefined && !/^[\w./@-]*\{version\}$/.test(p.tag)) bad.push('publish.tag: must end with {version}');
  return bad;
}
