# ship

Check a commit on your own machine, push it, and deploy it to your own server. No CI minutes, no third-party packages.

- **Clean checks.** Lanes run in parallel in a clean copy of the commit, with throw-away Docker services. A retry repeats only the lanes that failed.
- **Deploys that survive you.** The deploy runs on the server as a systemd job. Close the laptop, then `ship follow` to reattach.
- **Security checks.** Secrets in unpushed commits stop the release, and dependencies are checked for known vulnerabilities.
- **Any server.** Plain SSH, AWS, Google Cloud, Azure, Alibaba Cloud and Tencent Cloud.

## Requirements

- Your machine: macOS or Linux, Node 20+, git, OpenSSH, and Docker for check services and the dependency scan.
- The server: Linux with systemd, `flock`, and a user with passwordless `sudo` (or root).

## Install

```
git clone https://github.com/SpectreMercury/ship.git ~/ship
ln -s ~/ship/ship.mjs ~/.local/bin/ship     # any folder on your PATH
```

## Set up a project

1. Run `ship init` and fill in `ship.config.mjs`: the check commands, the server and the deploy script.
2. Write the deploy script. [examples/deploy.sh](examples/deploy.sh) is a small one for Docker Compose. It receives the variables in `deploy.env` and must print the `deploy.success` line once everything worked.
3. Commit both files, then try `ship check` and `ship status` before the first `ship`.

## Commands

```
ship                     check, confirm, push, deploy, smoke check (default: HEAD)
ship check               only run the checks
ship security            search the whole commit for secrets and vulnerable dependencies
ship status              what is live, and what is waiting
ship follow              reattach to the last deploy
ship smoke               run the smoke check
ship rollback --dry-run  preview a rollback; without --dry-run it really happens
```

Only committed work is released, and a commit must contain the latest `origin/main`, so nobody's work is overwritten. In an emergency, `ship --skip-checks "why"` skips the checks and the dependency scan, but not the secret scan.

## Targets

Each cloud uses its own official CLI, which you install and sign in to yourself. ship never handles cloud credentials.

> **Status:** Google Cloud is used in production, and the SSH deploy itself is tested on a real systemd server. AWS, Azure, Alibaba Cloud and Tencent Cloud are **experimental**: tested against stand-ins for their CLIs, not yet on real accounts. Reports are welcome.

| Server | `target` | Needs |
| --- | --- | --- |
| Any | `{ type: 'ssh', host: 'user@server' }` | `ssh` |
| AWS | `{ type: 'aws', instance: 'i-…', user: 'ubuntu', region: '…' }` | `aws` and its Session Manager plugin |
| Google Cloud | `{ type: 'gcp', instance: '…', zone: '…', project: '…' }` | `gcloud` |
| Azure | `{ type: 'azure', instance: '…', resourceGroup: '…' }` | `az` with the `ssh` extension |
| Alibaba Cloud | `{ type: 'aliyun', instance: 'i-…', region: '…', user: 'root' }` | `aliyun` |
| Tencent Cloud | `{ type: 'tencent', instance: 'ins-…', region: '…', user: 'ubuntu' }` | `tccli` |

How each one connects:

- **AWS** goes through Session Manager, so the instance needs no public address. `via: 'eice'` uses an EC2 Instance Connect Endpoint instead. Your SSH public key must already be on the instance.
- **Google Cloud** goes through IAP. `iap: false` connects directly.
- **Azure** uses `az ssh vm` with your Entra ID sign-in. Set `user` (and `key`) for a local account, `privateIp: true` to use the private address, or `subscription`.
- **Alibaba Cloud and Tencent Cloud** look up the instance's public address by its id, then use SSH with your key. For an instance without one, set `jump: 'user@bastion'`, or `privateIp: true` if you are on a VPN. Tencent Lighthouse ids (`lhins-…`) work too.

Options for SSH-based targets: `port`, `key` (private key file), `jump`; also `profile` for AWS, Alibaba Cloud and Tencent Cloud. `sudo: false` skips `sudo` when you log in as root.

For AWS, Azure, Alibaba Cloud and Tencent Cloud, the server's host key is accepted on the first connection and pinned to the instance; a changed key is refused. With `type: 'ssh'`, connect once by hand first.

## Security

- **Secrets.** Before every push, ship searches each unpushed commit for private keys, cloud and API keys, and files such as `.env`. A hit stops the release and is reported without printing the secret. Values that merely look like secrets are warnings. It recognises common formats, not every possible secret.
- **False alarms.** Put `ship:allow-secret` on the line, or list paths in `security.ignore`.
- **Dependencies.** Lock files are checked with [OSV-Scanner](https://google.github.io/osv-scanner/), which sends package names and versions to osv.dev. The default is to warn; `security.audit` can be `'block'` or `false`.
- **One deploy at a time.** The server holds a lock per project, so two people cannot deploy or roll back at once.

Good to know:

- Deploy scripts run **as root**. Anyone who can change them and run ship controls the server.
- Scripts, the values in `deploy.env` and logs stay in `/var/lib/ship/<project>/`, readable only by root. Keep secrets on the server (for example in its `.env`), not in the config.
- `ship.config.mjs` is code and runs on your machine. Read it before you run ship in someone else's project.
- Local check logs are in `~/.cache/ship/<project>/<commit>/`.

## Development

`npm test`

## License

[MIT](LICENSE)
