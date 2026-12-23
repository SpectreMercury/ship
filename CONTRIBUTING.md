# Contributing

Thank you for helping. Bug reports, reports from real cloud accounts and pull requests are all welcome.

## Reporting a bug

Open an [issue](https://github.com/SpectreMercury/ship/issues) with:

- what you ran, what you expected and what happened;
- your operating system, Node.js version and target type;
- the relevant output. **Remove host names, addresses, project ids and keys first**: issues are public.

Security problems do not belong in an issue. See [SECURITY.md](SECURITY.md).

AWS, Azure, Alibaba Cloud and Tencent Cloud are experimental. A short "this worked for me" with your CLI version is as useful as a bug report.

## Making a change

For anything larger than a small fix, open an issue first so we can agree on the approach.

```sh
git clone https://github.com/SpectreMercury/ship.git
cd ship
npm test
```

There is nothing to install or build. The tests need git, npm and OpenSSH, and never leave your machine.

| File | Contents |
| --- | --- |
| `ship.mjs` | The command line: everything that starts processes or uses the network. |
| `lib.mjs` | Config validation and the scripts sent to the server. |
| `targets.mjs` | How to reach a server on each cloud. |
| `publish.mjs` | Versions, manifests and changelogs for `ship publish`. |
| `init.mjs`, `templates/` | What `ship init` writes for Node.js and Rust projects. |
| `security.mjs` | Secret detection and the rating of vulnerabilities. |

Please keep to these rules:

- No third-party packages.
- All files except `ship.mjs` stay free of processes and network access, so they are easy to test.
- Every change in behaviour comes with a test, and with a line in [CHANGELOG.md](CHANGELOG.md).
- Test keys are put together at run time (`'AKIA' + '…'`), so secret scanners do not flag this repository.

If you change how deploys run on the server, also try a real deploy against a disposable machine and say so in the pull request.

By contributing, you agree that your work is released under the [MIT license](LICENSE).
