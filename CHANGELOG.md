# Changelog

Notable changes to ship. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## Unreleased

### Added

- Check a commit in a clean copy, push it, and deploy it as a systemd job on the server.
- `ship check`, `security`, `status`, `follow`, `smoke`, `rollback` and `init`.
- `ship publish`, which releases a package to npm or crates.io.
- `ship init` recognises Node.js and Rust projects, and writes a systemd deploy script and a rollback script for them.
- Targets for plain SSH and Google Cloud, and experimental targets for AWS, Azure, Alibaba Cloud and Tencent Cloud.
- A secret scan of every unpushed commit, which stops the release.
- A dependency scan with OSV-Scanner. High and critical vulnerabilities stop the release by default; `security.audit` sets the limit and `security.allow` lists exceptions.
- A lock on the server, so that two deploys or rollbacks of a project never overlap.
