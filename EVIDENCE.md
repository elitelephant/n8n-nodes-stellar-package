# Evidence

Package: `@elitelephant/n8n-nodes-stellar`  
Repo: https://github.com/elitelephant/n8n-nodes-stellar-package  
npm: https://www.npmjs.com/package/@elitelephant/n8n-nodes-stellar  

## Tip vs published npm (canonical)

**Package version tip and npm `latest` are both 0.0.4.** Provenance publish: GitHub Actions run [48996678638](https://github.com/elitelephant/n8n-nodes-stellar-package/actions/runs/48996678638) (Trusted Publisher OIDC). Tip `README.md` / `COMPLIANCE.md` now also carry a public URL to this file plus one sample Testnet explorer link (for npm page readers); that README text is **not** in the published **0.0.4** tarball until the next publish (**0.0.5**). Further product line: **0.0.5** (next deliverable), then **0.1.0** when the D2 milestone criteria are met. Local QA ≠ the published tarball (see capabilities below).

## Registry

| Version | Notes |
|---|---|
| **0.0.4** | Current **latest** on npm (2026-12-12). Published from GitHub Actions with provenance. Registry tarball sha256 `006875cb6b567b01505cf491a69cb0478a404377b376883d85cffea82422d84f`. Attestation: SLSA provenance v1 (`npm view @elitelephant/n8n-nodes-stellar@0.0.4 dist.attestations`; Sigstore https://search.sigstore.dev/?logIndex=4371523178). Publish source commit: `2c173984e90aaa6d1c4c1f15c91f74857a6ca718` (annotated tag `attestation-0.0.4-source`; tip history was later squashed). README in this tarball has no “not published” / workflow-off claim, but still uses a relative `EVIDENCE.md` pointer only — `EVIDENCE.md` is not in `package.json` `files`, and the tarball has no stellar.expert link (fixed on tip README; registry catch-up needs **0.0.5**). |
| **0.0.3** | Prior provenance publish (2026-12-11). Registry tarball sha256 `1fee17677c0363a6a6ef1fa1d64523b7739bbf15033729b680e6a0372d7a26bc`. Attestation: Sigstore https://search.sigstore.dev/?logIndex=4355978248. Publish run: [48899957469](https://github.com/elitelephant/n8n-nodes-stellar-package/actions/runs/48899957469). Source commit in attestation: `dfa553ec4cadaaa82f58f2763e94d0018f9967f5` (hex only; kept reachable via annotated tag `attestation-0.0.3-source` on `eab52fdc4caeed268138eab5c8e8e90e8b7ea4d7`, not a live branch). Bundled README/COMPLIANCE inside that tarball still claim “not published” / workflow off — superseded on the registry by **0.0.4**. |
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
| Suite: lint → build → check:xdr → check:controls → test → scan | Green on tip CI (263 tests; scan 0 findings; skippedChecks: provenance, source on local scan) |
| Provenance publish from GHA | **0.0.3** and **0.0.4** as above |
| Clean n8n QA (2.x + 3.x) + Agent Testnet | **Local QA only** (2026-12-10) on a local tarball labelled 0.0.3, sha256 `71e795f3…3639`, **not** the published registry sha256 for 0.0.3 (`1fee1767…26bc`) or 0.0.4 (`006875cb…d84f`). Scripted stub LLM + local custom-extensions install. **Not** installed from npm. Live Testnet / Agent-path proof against the registry package remains open |
| Live Testnet submit hashes (exploratory) | 4 successful Horizon Testnet payments (checked 2026-12-11) from local-tarball runs (**not** the npm package). Explorer: [2.x Sign+Submit](https://stellar.expert/explorer/testnet/tx/4624c883cc6d78e879871faccb1ba49d65f62b592fdd779af699851efbbe0d95), [2.x Agent path](https://stellar.expert/explorer/testnet/tx/0d4648b533c00e3ec06a95947fc5d35ff5d5d4c598606d51fc8179e2b5c66386), [3.x Sign+Submit](https://stellar.expert/explorer/testnet/tx/ff5c5653ba16e18d4dbc2e773401429258e2892d6c57724cc43dfeec53cfc3c0), [3.x Agent path](https://stellar.expert/explorer/testnet/tx/dea82d7b31211689a2f08b0bc561ec049c544667e19801edc92a374c59d8a1c0) |
| Mainnet public payment + hash | **Not done** |
| Tag **0.1.0** / D2 milestone complete | **Not claimed** |

## Packaging checks

| Check | Link / command |
|---|---|
| Scanner 0 findings (source + published file set) | Tip CI or `npm run ci` |
| Empty runtime dependencies (repo) | No `dependencies` field in `package.json` |
| Empty runtime dependencies (npm) | `npm view @elitelephant/n8n-nodes-stellar dependencies` prints nothing (checked on published **0.0.4**, 2026-12-12) |
| No `Horizon.Server(` / `setTimeout(` / `setInterval(` call sites in package source | Search `nodes/`, `credentials/`, `transport/`, `bundled/` (exclude `stellar-base.js`); also asserted in CI |
| SDK license + bundle explanation | `THIRD_PARTY_NOTICES.md`, `COMPLIANCE.md` |
| Commit-message policy | Local: `git config core.hooksPath .githooks` (**required**). CI: `scripts/check-commit-msg.mjs` on `GITHUB_SHA` |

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
