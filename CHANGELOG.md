# Changelog

All notable changes to `@elitelephant/n8n-nodes-stellar`.
Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions: [SemVer](https://semver.org/).

## [0.0.3] - 2026-12-10

### Added
- **Stellar Signer › Sign**: within-policy checks then `Keypair.sign` via bundled `/base`; optional Submit to Horizon from the wallet credential.
- CI assays: sign parity vs unbundled SDK, over-amount / bad destination reject, refuse still green, no secret in outputs.

### Changed
- Local package version **0.0.3** (not published; not `0.1.0`). Signing is no longer a not-implemented stub.
- Label honesty: README / COMPLIANCE / EVIDENCE / package description match what **runs** locally at 0.0.3 (Build + Sign + refuse). No provenance, Mainnet, or D2-complete claims.
- Hostile-audit + thermo-nuclear fixes: emptiness B includes positive Maximum Fee; Allowed Operations limited to payment-shaped types (empty → `payment` only); amount caps cumulative per asset across the Sign run; refuse open-ended / over-window `maxTime` (3600s); refuse fee-bump and muxed M destinations; Horizon network pin before Sign return; SEP-29 before returning a signature (non-empty memo payload); Keypair loaded only after policy PASS; `continueOnFail` asserts no secret leak and omits `signedXdr` on pin/SEP-29/submit failure; Stellar node `version: [1, 2]` with `defaultVersion: 2`.
- CI / suite controls: `npm run check:controls` (usableAsTool surface, policy locks, submit-kind partition); thermo-nuclear regression tests + Signer Submit fake-Horizon path; shared `test/helpers/fakeHorizon.ts`; publish workflow still hard-off but runs the same gates before a future provenance publish.

## Instawards week 1

**Summary.** The package is public on GitHub and npm with no runtime dependencies. n8n's community scanner passes on the source and on the published files, in public CI on every change.

**Progress vs. plan.** Goal for the week: a bundled build that passes the scanner on the published files. Result: passed, 0 findings, on both passes; 77 tests passing against a fake Horizon.

**Blockers and lessons.**
- The scanner rejected the bundled SDK at first: free `globalThis` uses, and one SDK string it read as a hardcoded secret. Fixed with an esbuild shim and a one-line rewrite, both documented in `COMPLIANCE.md`.
- `npm view <package> dependencies` printed `{}` while the field was declared empty. 0.0.2 drops the field, so it prints nothing.
- A publish failed with 404 because the npm login had expired. Logging in again fixed it.

**Links.**
- Video: [link]
- Post on X: [link]
- CI: https://github.com/elitelephant/n8n-nodes-stellar-package/actions/workflows/ci.yml
- npm: https://www.npmjs.com/package/@elitelephant/n8n-nodes-stellar

## [0.0.2] - 2026-12-09

### Changed
- `package.json` has no `dependencies` field, so `npm view` prints nothing.
- CI accepts a missing `dependencies` field and still fails on any runtime dependency.

## [0.0.1] - 2026-12-09

### Added
- **Stellar** node: Get Account, Get Payments, Get Transaction, Get Fee Stats and Check Paid.
- **Stellar Signer** node: submits a signed transaction XDR. It does not hold a secret key or sign yet.
- **Stellar Trigger** node: polls an account for new inbound payments.
- **Stellar API** credential: Horizon URL and network passphrase.
- One transport module on n8n's `httpRequest` for every Horizon call, in place of the SDK's Horizon client.
- Submit outcomes from a closed list, lookup by hash with n8n's `sleep` after an uncertain result, and the SEP-29 memo check.
- `@stellar/stellar-sdk/base` 17.1.0 bundled at build time with esbuild, so runtime `dependencies` stay empty.
- `THIRD_PARTY_NOTICES.md` and `COMPLIANCE.md`.
- CI on every push and pull request: lint, build, XDR parity, fake Horizon tests and both scanner passes.
