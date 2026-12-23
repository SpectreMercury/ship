<p align="center"><img src="assets/logo.svg" alt="" width="112"></p>

<h1 align="center">ship</h1>

<p align="center">Check a commit on your own machine, push it, and deploy it to your own server.</p>

<p align="center">
  <a href="https://github.com/SpectreMercury/ship/actions/workflows/test.yml"><img src="https://github.com/SpectreMercury/ship/actions/workflows/test.yml/badge.svg?branch=main" alt="test"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A5%2020-339933?logo=nodedotjs&logoColor=white" alt="Node 20+">
  <img src="https://img.shields.io/badge/dependencies-0-brightgreen" alt="No dependencies">
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-lightgrey" alt="macOS and Linux">
</p>

<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="assets/aws-dark.svg"><img src="assets/aws-light.svg" alt="AWS" height="28"></picture>
  &nbsp;&nbsp;
  <img src="assets/googlecloud.svg" alt="Google Cloud" height="28">
  &nbsp;&nbsp;
  <img src="assets/azure.svg" alt="Azure" height="28">
  &nbsp;&nbsp;
  <img src="assets/alibabacloud.svg" alt="Alibaba Cloud" height="28">
  &nbsp;&nbsp;
  <img src="assets/tencentcloud.svg" alt="Tencent Cloud" height="28">
</p>

ship is a small command-line release tool for teams that run their own servers. It does the work of a CI pipeline from your laptop, uses no CI minutes, and has no third-party packages.

- **Clean checks.** Checks run in a clean copy of the commit, in parallel lanes, with throw-away Docker services. A retry repeats only the lanes that failed.
- **Deploys that keep going.** The deploy runs on the server as a systemd job. If your connection drops, `ship follow` reattaches to it.
- **Security gate.** Secrets in unpushed commits stop the release. Dependencies are checked against current advisories.
- **Services and packages.** `ship` deploys any project; `ship init` writes the setup for Node.js and Rust. `ship publish` releases a package to npm or crates.io.
- **One command, any server.** Plain SSH, AWS, Google Cloud, Azure, Alibaba Cloud and Tencent Cloud.

```console
$ ship
my-project: 3f2a91c → 8673d16
  8673d16 Ada  Add invoice export
  1 commit(s) will be pushed to origin/main
✓ no known secrets in the commits to push

Check and deploy this? [y/N] y
✓ no known vulnerable dependencies
Checking 8673d16 in a clean copy: lint, test
✓ lint (12s)
✓ test (48s)
✓ all checks passed (1m04s)
✓ pushed to origin/main
▶ ops/deploy.sh
deploy complete: 8673d16…
✓ my-project 8673d16 is live (1m52s)
```

## Contents

[Requirements](#requirements) · [Quick start](#quick-start) · [Commands](#commands) · [How a release works](#how-a-release-works) · [Configuration](#configuration) · [Node.js and Rust services](#nodejs-and-rust-services) · [Publishing packages](#publishing-packages) · [Targets](#targets) · [Security](#security) · [Contributing](#contributing)

## Requirements

| Where | What |
| --- | --- |
| Your machine | macOS or Linux, Node.js 20+, git and OpenSSH. Docker, if checks need services and for the dependency scan. |
| The server | Linux with systemd and `flock`, and a user with passwordless `sudo` (or root). |

## Quick start

Install ship by cloning it and linking it into a folder on your `PATH`:

```sh
git clone https://github.com/SpectreMercury/ship.git ~/ship
ln -s ~/ship/ship.mjs ~/.local/bin/ship
```

Then, in your project:

1. Run `ship init`. In a Node.js or Rust project it writes the config, the deploy script and the rollback script; elsewhere it writes a config to fill in.
2. Set the server in `ship.config.mjs`, and check the settings at the top of the deploy script. For Docker Compose, start from [examples/deploy.sh](examples/deploy.sh).
3. Commit the files.
4. Try `ship check` and `ship status`. Neither changes anything on the server.
5. Run `ship`.

## Commands

| Command | What it does |
| --- | --- |
| `ship [commit]` | Check, confirm, push, deploy and smoke-test. The default commit is `HEAD`. |
| `ship check [commit]` | Run the security scans and the checks only. |
| `ship security [commit]` | Search the whole commit for secrets and vulnerable dependencies. |
| `ship status` | Show what is live and which commits are waiting. |
| `ship follow` | Reattach to the last deploy started from this machine. |
| `ship smoke` | Run the smoke check. |
| `ship rollback` | Run the project's rollback script, then the smoke check. |
| `ship publish [version]` | Publish a package to npm or crates.io. `version` is `patch`, `minor`, `major` or a full version; without it the current version is published. |
| `ship init` | Write a starter `ship.config.mjs`. |

| Option | Applies to | What it does |
| --- | --- | --- |
| `-y`, `--yes` | release, `rollback`, `publish` | Do not ask for confirmation. |
| `--only a,b` | `check` | Run only these lanes, without the security scans. |
| `--fresh` | release, `check` | Run lanes again even if they passed for this commit. |
| `--dry-run` | `rollback`, `publish` | Rollback: pass `--dry-run` to the script. Publish: do everything up to the push, including a rehearsal of the upload. |
| `--package` | `init` | Set up a package for `ship publish` instead of a service. |
| `--skip-checks "why"` | release | Emergency only: skip the checks and the dependency scan. The secret scan still runs. |

## How a release works

1. ship fetches `origin` and refuses a commit that does not contain the latest branch, so nobody's work is overwritten.
2. It searches the unpushed commits for secrets, shows what will go live, and asks for confirmation.
3. It scans dependencies and runs every check lane in a clean copy of the commit. Uncommitted changes are never part of a release.
4. It checks `origin` again, then pushes.
5. It sends the deploy scripts to the server, runs them as a systemd job and streams the log.
6. It confirms that the last script printed the `deploy.success` line, then runs the smoke check.

If any step fails, the release stops there.

## Configuration

`ship.config.mjs` is read from the commit being released, not from your working folder. `ship init` writes a commented starter; these are all the settings:

| Setting | Meaning |
| --- | --- |
| `name` | Required. Lower-case letters, digits and dashes. |
| `branch` | The branch to push to. Default: `main`. |
| `check.setup` | Commands that run once, before the lanes. |
| `check.env` | Environment variables for all checks. |
| `check.services.<name>` | A throw-away container: `image` and `port`, and optionally `env`, `args`, `command` and `ready` (a command that succeeds once it is up). |
| `check.lanes.<name>` | Required, at least one. `run` is a list of commands; `services` and `env` are optional. |
| `target` | The server; see [Targets](#targets). Like `deploy`, required unless the project only has `publish`. |
| `deploy.scripts` | Required. Scripts from the repository, run on the server in order. |
| `deploy.env` | Variables set in each deploy script. |
| `deploy.success` | Required. The exact line the last script prints when everything worked. |
| `deploy.deployedShaFile` | A file on the server where your deploy script writes the live commit. `ship status` needs it. |
| `smoke`, `rollback` | Optional scripts, also run on the server. |
| `publish` | A package for npm or crates.io; see [Publishing packages](#publishing-packages). |
| `security.audit` | Which vulnerable dependencies stop a release: `'high'` (default) for high and critical ones, `'block'` for any, `'warn'` for none. `false` turns the scan off. |
| `security.allow` | Advisory ids (`GHSA-…`, `CVE-…`, `GO-…`) that never stop a release, for vulnerabilities that do not affect you. |
| `security.ignore` | Paths that the secret scan skips. |
| `security.secrets` | `false` turns the secret scan off. |

Check commands and variables can use `{sha}`, `{dir}`, `{<service>.port}` and `{<service>.container}`. `deploy.env` and `deploy.success` can use `{sha}`.

## Node.js and Rust services

`ship init` recognises `package.json` and `Cargo.toml`. It fills the check lanes from your scripts (or `cargo fmt`, `clippy` and `test`) and writes `ops/ship/deploy.sh` and `ops/ship/rollback.sh`. These run the service under systemd, without Docker:

- Each release is built in its own folder on the server, as an unprivileged user named after the project. The live release keeps running meanwhile.
- The service then restarts on the new release. If the health check does not answer within about 30 seconds, or the service keeps crashing, the script puts the previous release back and the deploy fails.
- `ship rollback` switches to the previous release without a build. Database changes are not rolled back.

The server needs git, curl and Node.js or Rust, installed for all users. For a private repository, give root on the server a read-only deploy key. Settings and secrets go in `/srv/<name>/env` on the server, as `KEY=value` lines.

The service is down for the moment of the restart. If that is not acceptable, run two copies behind a proxy and change the script to restart them in turn.

## Publishing packages

`ship init --package` sets up a Node.js or Rust package. Then:

```sh
ship publish --dry-run   # rehearse; nothing is pushed or published
ship publish             # publish the version in the manifest, for a first release
ship publish minor       # raise the version and publish
```

`ship publish` raises the version in the manifest and its lock file and dates the `Unreleased` section of `CHANGELOG.md`, all in a clean copy. It runs the security scans, the checks and a rehearsal of the upload on that commit. Only then does it push the commit and the tag together, publish, and create the GitHub release. If publishing fails after the push, run `ship publish` again to finish.

| Setting | Meaning |
| --- | --- |
| `publish.registry` | Required. `'npm'` or `'crates'`. |
| `publish.path` | The package's folder in the repository. Default: the root. |
| `publish.build` | Commands that run in the clean copy before the upload. |
| `publish.access` | npm: `'public'` or `'restricted'`. A new scoped package needs `'public'` to be public. |
| `publish.tag` | The git tag. Default: `v{version}`. |
| `publish.githubRelease` | `true` creates a GitHub release with the changelog section. Needs the [GitHub CLI](https://cli.github.com). |

Sign in with `npm login` or `cargo login` first; ship uses that login and never reads it. Projects with `pnpm-lock.yaml` are published with pnpm. Pre-releases such as `2.0.0-rc.1` go to npm under the tag `next`. What goes into the package is up to its own manifest: `files` in `package.json`, `include` or `exclude` in `Cargo.toml`. ship publishes one package at a time, and cannot raise a Rust version that is inherited from the workspace.

## Targets

Each cloud uses its own official CLI, which you install and sign in to yourself. ship never handles cloud credentials.

> [!NOTE]
> Google Cloud is used in production, and the SSH deploy itself is tested on a real systemd server. AWS, Azure, Alibaba Cloud and Tencent Cloud are **experimental**: they are tested against stand-ins for their CLIs, not yet on real accounts. Reports are welcome.

| Server | `target` | Needs |
| --- | --- | --- |
| Any | `{ type: 'ssh', host: 'user@server' }` | `ssh` |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/aws-dark.svg"><img src="assets/aws-light.svg" alt="" height="16"></picture> AWS | `{ type: 'aws', instance: 'i-…', user: 'ubuntu', region: '…' }` | `aws` and its Session Manager plugin |
| <img src="assets/googlecloud.svg" alt="" height="16"> Google Cloud | `{ type: 'gcp', instance: '…', zone: '…', project: '…' }` | `gcloud` |
| <img src="assets/azure.svg" alt="" height="16"> Azure | `{ type: 'azure', instance: '…', resourceGroup: '…' }` | `az` with the `ssh` extension |
| <img src="assets/alibabacloud.svg" alt="" height="16"> Alibaba Cloud | `{ type: 'aliyun', instance: 'i-…', region: '…', user: 'root' }` | `aliyun` |
| <img src="assets/tencentcloud.svg" alt="" height="16"> Tencent Cloud | `{ type: 'tencent', instance: 'ins-…', region: '…', user: 'ubuntu' }` | `tccli` |

**AWS** goes through Session Manager, so the instance needs no public address. `via: 'eice'` uses an EC2 Instance Connect Endpoint instead. Your SSH public key must already be on the instance.

**Google Cloud** goes through IAP. `iap: false` connects directly.

**Azure** uses `az ssh vm` with your Entra ID sign-in. Set `user` (and `key`) for a local account, `privateIp: true` to use the private address, or `subscription`.

**Alibaba Cloud and Tencent Cloud** look up the instance's public address by its id, then use SSH with your key. For an instance without one, set `jump: 'user@bastion'`, or `privateIp: true` if you are on a VPN. Tencent Lighthouse ids (`lhins-…`) work too.

More options:

- `port`, `key` (private key file) and `jump` for SSH-based targets.
- `profile` for AWS, Alibaba Cloud and Tencent Cloud.
- `sudo: false` when you log in as root.

For AWS, Azure, Alibaba Cloud and Tencent Cloud, the server's host key is accepted on the first connection and pinned to the instance; a changed key is refused. With `type: 'ssh'`, connect once by hand first.

## Security

**Secrets.** Before every push, ship searches each unpushed commit for private keys, cloud and API keys, and files such as `.env`. A hit stops the release and is reported without printing the secret. Values that merely look like secrets are warnings. ship recognises common formats, not every possible secret. For a false alarm, put `ship:allow-secret` on the line or list the path in `security.ignore`.

**Dependencies.** Lock files are checked with [OSV-Scanner](https://google.github.io/osv-scanner/), which sends package names and versions to [osv.dev](https://osv.dev). Every run asks for the current advisories. A high or critical vulnerability (CVSS 7.0 or more) or a malicious package stops the release before the push; anything lower, or not rated yet, is a warning. `security.audit` changes that limit.

ship compares versions only. It cannot tell whether your code uses the vulnerable part, so list the advisories that do not affect you in `security.allow`. If the scan cannot run, for example because Docker is not running, ship prints a warning and continues; only `security.audit: 'block'` stops then too.

**One deploy at a time.** The server holds a lock per project, so two people cannot deploy or roll back at once.

**What ship does not do.** These checks run when you use ship. A plain `git push` bypasses them, and ship does not watch releases that are already live.

> [!IMPORTANT]
> - Deploy scripts run **as root**. Anyone who can change them and run ship controls the server.
> - Scripts, the values in `deploy.env` and logs stay in `/var/lib/ship/<project>/`, readable only by root. Keep secrets on the server, not in the config.
> - `ship.config.mjs` is code and runs on your machine. Read it before you run ship in someone else's project.

To report a vulnerability in ship itself, see [SECURITY.md](SECURITY.md).

## Contributing

Bug reports, cloud reports and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md). Changes are listed in [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE). The cloud logos are trademarks of their owners; see [assets/NOTICE](assets/NOTICE).
