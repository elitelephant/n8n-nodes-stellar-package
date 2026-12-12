# Evidence

Package: `@elitelephant/n8n-nodes-stellar`  
Repo: https://github.com/elitelephant/n8n-nodes-stellar-package  
npm: https://www.npmjs.com/package/@elitelephant/n8n-nodes-stellar  

## Tip vs published npm (canonical)

**Tip `main` is prepared as 0.0.4; npm `latest` is still 0.0.3 until this publish finishes.** After a successful 0.0.4 publish, this section is updated to say tip and latest are aligned at **0.0.4**. Further product line after that: **0.0.5** (next deliverable), then **0.1.0** when the D2 milestone criteria are met. Do not treat tip commits alone as proof of a registry version. Local QA ≠ the published tarball.

## Registry

| Version | Notes |
|---|---|
| **0.0.4** | Tip version in this checkout (`package.json`). Publish pending / in progress from GitHub Actions Trusted Publisher. |
| **0.0.3** | Current **latest** on npm until 0.0.4 lands (2026-12-11). Published from GitHub Actions with provenance (Trusted Publisher OIDC). Registry tarball sha256 `1fee17677c0363a6a6ef1fa1d64523b7739bbf15033729b680e6a0372d7a26bc`. Attestation: SLSA provenance v1 (`npm view @elitelephant/n8n-nodes-stellar@0.0.3 dist.attestations`; Sigstore https://search.sigstore.dev/?logIndex=4355978248). Publish run: [48899957469](https://github.com/elitelephant/n8n-nodes-stellar-package/actions/runs/48899957469). Source commit in attestation: `dfa553ec4cadaaa82f58f2763e94d0018f9967f5` (reachable on `archive/pre-h2-rewrite-eab52fd` until that branch is removed after 0.0.4; equivalent tip tree on main: `86aa3b0c1ceca818d4577dd36145914d6aad14a3`). Bundled README/COMPLIANCE inside the 0.0.3 tarball still claim “not published” / workflow off — this **0.0.4** cut corrects that on the registry. |
| **0.0.2** | Published without provenance; does not sign. |
| **0.0.1** | First public npm; tag freeze `v0.0.1`. |
| **0.0.0-stage** | Earlier stage cut. |

Not `0.1.0`.

## Capabilities (what the package can do)

| Capability | Status |
|---|---|
| Payment › Build (unsigned XDR; XLM + issued) | Present; covered by suite |
| Signer refuse without a complete policy + English *why* | Present; covered by suite. Fixture `test/fixtures/signer-refuse-execution.json` is hand-written in n8n’s shape, **not** exported from a real n8n run |
| Signer Sign within policy (+ optional submit) | Present; covered by suite (fake Horizon) |
| `usableAsTool` Stellar + Signer; Trigger outside | Present in node defs; asserted by `check:controls` and the suite |
| Suite: lint → build → check:xdr → check:controls → test → scan | Green on tip CI (263 tests; scan 0 findings; skippedChecks: provenance, source until publish) |
| Provenance publish from GHA | **0.0.3** as above; **0.0.4** this publish cycle |
| Clean n8n QA (2.x + 3.x) + Agent Testnet | **Local QA only** (2026-12-10) on a local tarball labelled 0.0.3, sha256 `71e795f3…3639`, **not** the published registry sha256 `1fee1767…26bc`. Scripted stub LLM + local custom-extensions install. **Not** installed from npm. Live Testnet / Agent-path proof against the registry package remains open |
| Live Testnet submit hashes (exploratory) | 4 successful Horizon Testnet payments (checked 2026-12-11) from local-tarball runs (**not** the npm package). Explorer: [2.x Sign+Submit](https://stellar.expert/explorer/testnet/tx/4624c883cc6d78e879871faccb1ba49d65f62b592fdd779af699851efbbe0d95), [2.x Agent path](https://stellar.expert/explorer/testnet/tx/0d4648b533c00e3ec06a95947fc5d35ff5d5d4c598606d51fc8179e2b5c66386), [3.x Sign+Submit](https://stellar.expert/explorer/testnet/tx/ff5c5653ba16e18d4dbc2e773401429258e2892d6c57724cc43dfeec53cfc3c0), [3.x Agent path](https://stellar.expert/explorer/testnet/tx/dea82d7b31211689a2f08b0bc561ec049c544667e19801edc92a374c59d8a1c0) |
| Mainnet public payment + hash | **Not done** |
| Tag **0.1.0** / D2 milestone complete | **Not claimed** |

## Packaging checks

| Check | Link / command |
|---|---|
| Scanner 0 findings (source + published file set) | Tip CI or `npm run ci` |
| Empty runtime dependencies (repo) | No `dependencies` field in `package.json` |
| Empty runtime dependencies (npm) | `npm view @elitelephant/n8n-nodes-stellar dependencies` prints nothing (checked on published **0.0.3**, 2026-12-11) |
| No `Horizon.Server(` / `setTimeout(` / `setInterval(` call sites in package source | Search `nodes/`, `credentials/`, `transport/`, `bundled/` (exclude `stellar-base.js`); also asserted in CI |
| SDK license + bundle explanation | `THIRD_PARTY_NOTICES.md`, `COMPLIANCE.md` |
| Commit-message policy | Local: `git config core.hooksPath .githooks` (required). CI: `scripts/check-commit-msg.mjs` on `GITHUB_SHA` |

## Version line

| Version | Meaning |
|---|---|
| **0.0.1** | First public npm |
| **0.0.2** | Published without provenance (no runtime `dependencies` field; does not sign) |
| **0.0.3** | Build + Sign + refuse; first GHA provenance publish |
| **0.0.4** | Docs/registry honesty cut (tip README/COMPLIANCE match published status; commit-message CI) |
| **0.0.5** | Next deliverable line after 0.0.4 |
| **0.1.0** | D2 milestone (only when agreed criteria are met) |
| **0.2.0** | Later milestone |
