# Security policy

## Supported versions

Fixes are made on the `main` branch. Update to the latest commit before you report a problem.

## Reporting a vulnerability

Please do not describe a vulnerability in a public issue.

Use [**Report a vulnerability**](https://github.com/SpectreMercury/ship/security/advisories/new) on the Security tab. If that is not available to you, open an issue that only asks for a private contact, without any details.

Please include the affected version or commit, the steps to reproduce the problem and its impact.

## Scope

In scope, for example:

- a commit, config value or server reply that makes ship run something it should not;
- a secret printed or stored where others can read it;
- a way around the checks, the secret scan or the deploy lock while using ship.

Not a vulnerability: code in a project's own `ship.config.mjs` or deploy scripts, which ship runs on purpose, and a secret in a format the scan does not know. For the second, an ordinary issue is welcome.
