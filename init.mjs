// What `ship init` writes for a project. Pure: no processes, no network. Tested in test/init.test.mjs.
import { sq } from './lib.mjs';
import { cargoPackage } from './publish.mjs';

const slug = (s) => {
  const v = String(s).toLowerCase().replace(/^@[^/]*\//, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30).replace(/-+$/, '');
  return /^[a-z]/.test(v) ? v : `app-${v || 'x'}`; // also the name of a Linux user
};
const js = (v) => `'${String(v).replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
const list = (a) => `[${a.map(js).join(', ')}]`;

const MANAGERS = [
  ['pnpm-lock.yaml', { install: 'pnpm install --frozen-lockfile', run: 'pnpm run' }],
  ['yarn.lock', { install: 'yarn install --frozen-lockfile', run: 'yarn run' }],
  ['bun.lock', { install: 'bun install --frozen-lockfile', run: 'bun run' }],
  ['package-lock.json', { install: 'npm ci', run: 'npm run' }],
];

/** `read(path)` returns a file's text or null. Null when the project is neither Node.js nor Rust. */
export function detect(read, folder) {
  const cargo = read('Cargo.toml');
  const manifest = read('package.json');
  if (manifest) {
    const p = JSON.parse(manifest);
    const m = MANAGERS.find(([f]) => read(f) !== null)?.[1] ?? { install: 'npm install --no-audit --no-fund', run: 'npm run' };
    const has = (s) => p.scripts?.[s] && !/no test specified/.test(p.scripts[s]);
    const lanes = Object.fromEntries(['lint', 'typecheck', 'test', 'build'].filter(has).map((s) => [s, [`${m.run} ${s}`]]));
    if (!Object.keys(lanes).length) lanes.syntax = [`node --check ${sq(p.main ?? 'index.js')}`];
    return {
      kind: 'node', name: slug(p.name ?? folder), setup: [m.install], lanes, registry: 'npm',
      build: [m.install, ...(has('build') ? [`${m.run} build`] : [])],
      start: `env NODE_ENV=production ${has('start') ? `${m.run} start` : `node ${sq(p.main ?? 'index.js')}`}`, port: 3000,
    };
  }
  if (cargo) {
    const pkg = cargoPackage(cargo);
    const locked = read('Cargo.lock') === null ? '' : ' --locked';
    const bin = /^\s*\[\[bin\]\][^[]*?^\s*name\s*=\s*"([^"]+)"/m.exec(cargo)?.[1] ?? pkg?.name ?? folder;
    return {
      kind: 'rust', name: slug(pkg?.name ?? folder), registry: 'crates',
      lanes: { fmt: ['cargo fmt --all --check'], clippy: [`cargo clippy --workspace --all-targets${locked} -- -D warnings`], test: [`cargo test --workspace${locked}`] },
      build: [`cargo build --release${locked}`, `install -D "$CARGO_TARGET_DIR/release/${bin}" bin/${bin}`], start: `./bin/${bin}`, port: 8080,
    };
  }
  return null;
}

/** The text of ship.config.mjs for a detected project: a service on a server, or a package on a registry. */
export function configText(p, { pkg }) {
  const rust = p.kind === 'rust';
  const lanes = Object.entries(p.lanes).map(([n, run]) => `      ${n}: { run: ${list(run)} },\n`).join('');
  const what = pkg ? `
  // "ship publish patch" (or minor, major, 1.2.3) raises the version, checks,
  // tags, pushes and publishes. "ship publish" publishes the version as it is.
  publish: {
    registry: '${p.registry}',${rust ? '' : `\n    build: ${list(p.build)},`}
    githubRelease: true,
  },
` : `
  // Other servers: see "Targets" in ship's README.
  target: { type: 'ssh', host: 'user@server' },

  deploy: {
    // The build and start commands, the address of the repository and the
    // health check are at the top of this script.
    scripts: ['ops/ship/deploy.sh'],
    env: { RELEASE_SHA: '{sha}' },
    success: 'deploy complete: {sha}',
    deployedShaFile: '/srv/${p.name}/deployed-sha',
  },
  rollback: 'ops/ship/rollback.sh',
`;
  return `${rust ? "import { homedir } from 'node:os';\n\n" : ''}/** Release settings for \`ship\`. Never put secrets here${pkg ? '' : `; they belong in /srv/${p.name}/env on the server`}. */
export default {
  name: '${p.name}',
  branch: 'main',

  check: {${rust ? `
    // Outside the clean copy, so dependencies are not compiled again for every release.
    env: { CARGO_TARGET_DIR: \`\${homedir()}/.cache/ship/${p.name}/target\` },` : ''}${p.setup ? `
    setup: ${list(p.setup)},` : ''}
    // Lanes run side by side; the commands inside one lane run in order.
    lanes: {
${lanes}    },
  },
${what}
  // High and critical vulnerabilities stop a release. \`allow\` lists advisories that do not affect you.
  security: { audit: 'high', allow: [] },
};
`;
}

/** Fill the settings at the top of a script in templates/. */
export function scriptText(template, p, repo) {
  const values = { APP: p.name, REPO: repo, BUILD: p.build.join(' && '), START: p.start, HEALTH_URL: `http://127.0.0.1:${p.port}/` };
  return template.replace(/@([A-Z_]+)@/g, (_, k) => sq(values[k]));
}
