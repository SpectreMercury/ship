/** Release settings for `ship`. Never put secrets here; they stay in the server's .env. */
export default {
  name: 'my-project',
  branch: 'main',

  check: {
    // Runs first, in a clean copy of the commit.
    setup: ['pnpm install --frozen-lockfile --prefer-offline'],
    // Throw-away Docker containers. Use {postgres.port} in env and commands.
    services: {
      postgres: {
        image: 'postgres:16-alpine',
        port: 5432,
        env: { POSTGRES_USER: 'test', POSTGRES_PASSWORD: 'test', POSTGRES_DB: 'test' },
        ready: 'pg_isready -h 127.0.0.1 -U test -d test',
      },
    },
    // Lanes run side by side; the commands inside one lane run in order.
    lanes: {
      lint: { run: ['pnpm lint'] },
      test: {
        services: ['postgres'],
        env: { DATABASE_URL: 'postgresql://test:test@127.0.0.1:{postgres.port}/test' },
        run: ['pnpm test'],
      },
    },
  },

  // Any server:    { type: 'ssh', host: 'user@server' }
  // AWS:           { type: 'aws', instance: 'i-…', user: 'ubuntu', region: '…' }
  // Google Cloud:  { type: 'gcp', instance: '…', zone: '…', project: '…' }
  // Azure:         { type: 'azure', instance: '…', resourceGroup: '…' }
  // Alibaba Cloud: { type: 'aliyun', instance: 'i-…', region: '…', user: 'root' }
  // Tencent Cloud: { type: 'tencent', instance: 'ins-…', region: '…', user: 'ubuntu' }
  target: { type: 'ssh', host: 'user@server' },

  deploy: {
    // Run on the server as root, one after another; the env below is set in each.
    scripts: ['ops/deploy.sh'],
    env: { RELEASE_SHA: '{sha}' },
    // The last script must print exactly this line when it is really done.
    success: 'deploy complete: {sha}',
    // Written by the deploy script with the live commit; used by `ship status`.
    deployedShaFile: '/var/lib/my-project/deployed-sha',
  },

  // Secrets in unpushed commits always stop a release. So do dependencies with a
  // high or critical vulnerability; 'block' stops on any, 'warn' on none, and
  // false turns the scan off. `allow` lists advisories that do not affect you.
  security: { audit: 'high', allow: [] },

  // Optional scripts, also run on the server.
  // smoke: 'ops/smoke.sh',
  // rollback: 'ops/rollback.sh',
};
