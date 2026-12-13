# Changelog

All notable changes to `@elitelephant/n8n-nodes-stellar`.
Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions: [SemVer](https://semver.org/).

## [Unreleased]

### Changed
- **Behaviour:** Maximum Amounts are scoped per **workflow execution** (n8n `getContext('flow')`, keyed by wallet credential identity). Loop turns and Agent tool calls in the same run share one budget; spend is still committed only after a successful sign. A new workflow run starts fresh. Concurrent executions and other workflows using the same credential are **not** covered (each gets a full cupo). Sign reloads spend from flow context before each dry/commit so parallel branches cannot both spend the same remainder. Docs, credential UI help, and refusal copy updated accordingly.
- **Submit:** HTTP 200 is `success` only when body `successful === true` (missing/false → `transaction_failed`).
- **SEP-29:** payment-destination Horizon **404** refuses Sign/Submit (aligns with Build; closes TOCTOU). `createAccount` destinations omitted from SEP-29 probes.
- **SDK:** `@stellar/stellar-sdk` /base bumped **17.1.0 → 17.5.0** (CAP-84 / protocol 30; SOW 17.1 pin superseded). Rebundle, notices, `check:xdr`, Address smoke.
- **Agent:** Operation `_editorDecoy` keeps the editor heuristic. Community scanner requires `action` on every Operation option (inline eslint-disable does not pass `npm run scan`), so the decoy keeps a non-callable “Do not use — editor placeholder only” action; `execute` refuses before credentials/spend. Residual platform limit: Agent auto tool labels may still list that action.
- **Trigger:** Fetch Test Event never clears the production cursor/scope when Account ID or credential differ for the sample. Cursor scope uses the same `normalizeHorizonUrl` as transport. Bootstrap picks tip/prev among inbound ops only (outbound tip cannot hide a recent deposit). README documents the publish-gap burst residual (only the tip is recovered).
- **Horizon URL:** `normalizeHorizonUrl` still upgrades public `http://` → `https://`, but keeps cleartext http for `localhost` / `127.0.0.1` / `::1` (Raven/quickstart `http://localhost:8000`).
- **Check Paid:** **Match Any Memo** requires at least one of Received After / Since Transaction Hash / Since Cursor (fail closed). Text memo match trims both ends; Build trims text memos on write. Dedicated test: account payments 404 → `paid: false`.

## [0.0.5] - 2026-12-12

Docs, evidence, and Signer/Build/Trigger remediation for the tip. Version **0.0.5** in `package.json`. Confirm registry with `npm view @elitelephant/n8n-nodes-stellar version`. No Mainnet claim. Tip-candidate every-ops matrix recorded (including sign-no-submit and SEP-29 / StrictSend / source / budget refuses on clean n8n 2.x + 3.x). Tip-pack Agent CoA recorded with real OpenRouter model on 2.x + 3.x (`evidence/agent/`, community node types). Portable Signer refuse executions under `evidence/signer-refuse/`.

### Added
- `CREDENTIALS.md` — `stellarApi` / `stellarWalletApi`, policy minimum, StrictSend same-asset note, wallet source / Build pin / `minTime`, and what must not appear in outputs.
- Package `AGENTS.md` — Stellar / Signer as AI Agent tools; refuse without a complete policy and stable English *why* (refuse on every path); Sign order dry → SEP-29 → commit+sign.
- `docs/next-steps.md` — short later-work note (RPC move, n8n approval, more operations). Get Payments stays listed as already in the package.
- Signer remediation suite: dry-before-SEP-29 order spy, multi-item cupo, StrictSend refuse, StrictReceive dest cap, op.source, Build pin/`minTime`, Sign future `minTime`, submit-fail keeps `signedXdr`.
- `evidence/every-ops-matrix.md` — tip-candidate (not registry) every-ops PASS summary for local tip pack on n8n 2.x + 3.x, including sign-no-submit, SEP-29 memo_required, StrictSend cross-asset, source-mismatch, and over-budget refuses.
- `evidence/agent/{2.x,3.x}/` — tip-candidate Agent CoA (OpenRouter `openai/gpt-4o-mini`, reimportable workflow + execution with community `@elitelephant/n8n-nodes-stellar.*` types and `REPLACE_*`).

- `examples/build-sign-basic.json` — importable Build → Sign (no submit) workflow with `REPLACE_*` credential ids.
- Trigger poll: Fetch Test Event sample, network-scoped cursor, publish-gap bootstrap, multi-page drain, unfunded 404 → cursor `0`, SAC inbound emit, memo join.
- `evidence/signer-refuse/` — sanitized tip-candidate refuse executions (incomplete policy, SEP-29, path, source, budget) on 2.x + 3.x.

### Changed
- Check Paid: **Match Any Memo** (empty Memo no longer silently matches any payment); Hash/Return accept 64-hex or exact Horizon base64; pin Horizon network; refuse non-Horizon 200 bodies; 404 unfunded → `paid: false`; SAC muxed via `destination_muxed_id`; **Received After** / **Since Transaction Hash** / **Since Cursor** plus per-execute used-hash exclusion (H-REUSE).
- Build / Check Paid: coerce numeric Amount/Memo; refuse blank Asset Code; Time Limit accepts numeric text (`"30"`); optional **Fee (Stroops)**; `suggestFee` uses `fee_charged.p50` under congestion; `http://` Horizon URLs normalize to `https://`.
- Get Payments: one item per payment, Limit 1–200, `join=transactions`, muxed filter, **Simplify** (also Get Account). Search Limit capped at 200 with a clear error.
- Continue (error output): failed items use only `error`/`details` so n8n routes to the Error branch (Stellar + Signer).
- Signer **Sign**: decode → dry policy (no spend commit; wallet G source guard before `Keypair.fromSecret`) → SEP-29 → commit spend + Keypair.sign; keep `signedXdr` when optional Horizon submit fails after a valid sign (`continueOnFail` item JSON, or `NodeApiError` body when throwing). Invalid XDR / already-signed envelopes set `refused: true`; Resource+Operation so Agent tool `action` texts differ; Operation decoy keeps the field visible.
- Build/Sign share `MIN_TIME_SLACK_SECONDS` (`transport/minTimeSlack.ts`) for the ±60s clock window.
- Path payments: StrictReceive caps destination vs send; StrictSend refused when destination asset differs from send (delivery not capped by `destMin`).
- Source guard: transaction source and each operation source must be the wallet G. Build pins Horizon passphrase (same helper as Sign/Submit) and sets `minTime` ≈ now − 60s; Sign refuses `minTime` more than 60s ahead.
- README / COMPLIANCE / AGENTS / CREDENTIALS: Sign order, StrictSend, source, Build pin, and `minTime` aligned with that code; Submit toggle copy prefers plain Testnet/Public wording; Agent empty-tool note for older Agent versions; batch / identical-hash / fee congestion honesty.
- README Testnet table: four Horizon payments from clean n8n with npm `@elitelephant/n8n-nodes-stellar@0.0.4` (n8n 2.50.9 and 3.5.5), with stellar.expert links. Earlier local-tarball exploratory hashes are not listed here.
- `EVIDENCE.md`: tip remediation candidate vs npm `0.0.4`; tip-candidate every-ops PASS table with explorer hashes and refuse-why rows; tip-candidate Agent CoA (OpenRouter real model) PASS both channels; prior registry Agent rows demoted (stub history only); Mainnet not done; workspace QA trees are not portable public proof.
- Fixture `test/fixtures/signer-refuse-execution.json`: CI shape from registry `0.0.4` incomplete-policy refuse; comments clarify refuse (not Sign success theater) and that it is not tip CoA.
- `package.json` `files` includes `EVIDENCE.md`, `CREDENTIALS.md`, `AGENTS.md`, `docs/next-steps.md`, and `evidence/**` so the next npm pack can ship them. Tip vs npm status stays in `EVIDENCE.md` only. `n8n.strict` is `false` (custom eslint ignores for `test/` / `scripts/`).
- README Install: n8n 3.x `N8N_UNVERIFIED_PACKAGES_ENABLED`, Docker `--legacy-peer-deps`, 0.0.2 → Resource Payment upgrade note; Trigger section documents bootstrap/manual/cursor/SAC.
- Credential Test: Horizon-shaped `/` + matching `network_passphrase`; wallet also checks `S…` secret format (no seed echo).
- EVIDENCE honesty: no packed “not published yet”; build-payment hashes labeled unsigned; internal lab labels scrubbed from packed evidence docs.

## [0.0.4] - 2026-12-12

### Changed
- README and COMPLIANCE no longer carry release status (published version, workflow on/off); that lives in `EVIDENCE.md` only. This cut replaces the 0.0.3 tarball copies that still said "not published" / "`publish.yml` stays `if: false`".
- README and COMPLIANCE list `check:controls` in the gate order.
- Commit-message policy: required `core.hooksPath .githooks`, shared checker `scripts/check-commit-msg.mjs`, and the same check in CI on `GITHUB_SHA`.
- Next deliverable line after this cut is **0.0.5** (not implemented here).

## [0.0.3] - 2026-12-11

### Added
- **Stellar Signer › Sign**: within-policy checks then `Keypair.sign` via bundled `/base`; optional Submit to Horizon from the wallet credential.
- CI checks: sign parity vs unbundled SDK, over-amount / bad destination reject, refuse still passes, no secret in outputs.

### Changed
- Signing is no longer a not-implemented stub. Not `0.1.0`.
- First version published from GitHub Actions (`publish.yml`, Trusted Publisher OIDC) with a provenance attestation.
- Policy hardening: incomplete policy includes a positive Maximum Fee; Allowed Operations limited to payment-shaped types (empty → `payment` only); amount caps cumulative per asset across the Sign run; refuse open-ended / over-window `maxTime` (3600s); refuse fee-bump and muxed M destinations; Horizon network pin before Sign return; SEP-29 before returning a signature (non-empty memo payload); Keypair loaded only after policy PASS; `continueOnFail` asserts no secret leak and omits `signedXdr` on pin/SEP-29/submit failure; Stellar node `version: [1, 2]` with `defaultVersion: 2`.
- CI / suite controls: `npm run check:controls` (usableAsTool surface, policy locks, submit-kind partition); Signer policy regression tests + Signer Submit fake-Horizon path; shared `test/helpers/fakeHorizon.ts`; Publish workflow: owner gate (owner actor, `main`, owner-signed commit), separate build and publish jobs (id-token only in publish), actions pinned by SHA, the same gates as CI before packing.

## Week 2

**Summary.** 0.0.3 is on npm, published from GitHub Actions with a provenance attestation and no npm token. The Stellar node builds an unsigned payment, and the Signer signs it only within the wallet credential's policy. With no policy, it refuses and says why.

**Progress vs. plan.** Milestone for the week: 0 scanner errors on both passes, with the full test suite passing. Result: the scanner passed with 0 findings, and 263 tests passed in 11 files, in public CI on the latest commit. Signing within a policy, the no-policy refusal, `usableAsTool` on the Stellar node and the Signer, and the publish with provenance were planned for week 3 and are done.

**Blockers and lessons.**
- The first publish from GitHub Actions failed: npm read `out/<tarball>` as a GitHub shorthand and tried `git ls-remote`. Fixed by publishing `./out/<tarball>`.
- The README and COMPLIANCE inside the published 0.0.3 still say "not published". The repository copies are fixed (`[Unreleased]`); the npm page shows the old text until the next version.

**Links.**
- Video: https://youtu.be/j_ug5qyzG2Q
- CI, latest run: https://github.com/elitelephant/n8n-nodes-stellar-package/actions/runs/48902296940
- Publish run: https://github.com/elitelephant/n8n-nodes-stellar-package/actions/runs/48899957469
- npm: https://www.npmjs.com/package/@elitelephant/n8n-nodes-stellar

## Week 1

**Summary.** The package is public on GitHub and npm with no runtime dependencies. n8n's community scanner passes on the source and on the published files, in public CI on every change.

**Progress vs. plan.** Goal for the week: a bundled build that passes the scanner on the published files. Result: passed, 0 findings, on both passes; 77 tests passing against a fake Horizon.

**Blockers and lessons.**
- The scanner rejected the bundled SDK at first: free `globalThis` uses, and one SDK string it read as a hardcoded secret. Fixed with an esbuild shim and a one-line rewrite, both documented in `COMPLIANCE.md`.
- `npm view <package> dependencies` printed `{}` while the field was declared empty. 0.0.2 drops the field, so it prints nothing.
- A publish failed with 404 because the npm login had expired. Logging in again fixed it.

**Links.**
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
