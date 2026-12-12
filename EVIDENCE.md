# Evidence

Package: `@elitelephant/n8n-nodes-stellar`  
Repo: https://github.com/elitelephant/n8n-nodes-stellar-package  
npm: https://www.npmjs.com/package/@elitelephant/n8n-nodes-stellar  

## Tip vs published npm (canonical)

| Surface | Version / note |
|---|---|
| GitHub tip | Tracks **0.0.4** in `package.json` until the next release. README lists four Testnet explorer links + full hashes. `package.json` `files` includes `EVIDENCE.md` so the next publish ships this file in the tarball. |
| npm `latest` | **0.0.4** (2026-12-12). Provenance: run [48996678638](https://github.com/elitelephant/n8n-nodes-stellar-package/actions/runs/48996678638). Tarball sha256 `006875cb6b567b01505cf491a69cb0478a404377b376883d85cffea82422d84f`. Attestation source commit tagged `attestation-0.0.4-source`. That tarball’s README has a relative `EVIDENCE.md` pointer only (no explorer links; `EVIDENCE.md` was not in `files` yet). |
| Next publish | **0.0.5** — planned to carry tip README (hashes + stellar.expert links) and this `EVIDENCE.md` inside the npm pack. Not published yet. |

Do not infer registry status from the README alone; use this file and `npm view @elitelephant/n8n-nodes-stellar version`.

## Registry

| Version | Notes |
|---|---|
| **0.0.4** | Current **latest**. GHA Trusted Publisher + SLSA provenance (`npm view @elitelephant/n8n-nodes-stellar@0.0.4 dist.attestations`; Sigstore https://search.sigstore.dev/?logIndex=4371523178). |
| **0.0.3** | Prior provenance publish (2026-12-11). Tarball sha256 `1fee17677c0363a6a6ef1fa1d64523b7739bbf15033729b680e6a0372d7a26bc`. Sigstore https://search.sigstore.dev/?logIndex=4355978248. Run [48899957469](https://github.com/elitelephant/n8n-nodes-stellar-package/actions/runs/48899957469). Attestation `gitCommit` `dfa553ec4cadaaa82f58f2763e94d0018f9967f5` kept via tag `attestation-0.0.3-source`. Bundled README inside that tarball still said “not published” — superseded by **0.0.4**. |
| **0.0.2** | Published without provenance; does not sign. |
| **0.0.1** | First public npm; tag `v0.0.1`. |
| **0.0.0-stage** | Earlier stage cut. |

Not `0.1.0`.

## Testnet transactions (exploratory)

Four successful Horizon Testnet payments (checked 2026-12-11). Same set as in `README.md`.

**Limits:** local-tarball QA on 2026-12-10 (label 0.0.3, sha256 `71e795f3…3639`), **not** registry 0.0.3 (`1fee1767…26bc`) or 0.0.4 (`006875cb…d84f`). Stub LLM + custom-extensions install. **Not** from npm. Registry-package Testnet / Agent proof remains open.

| Path | n8n | Hash | Explorer |
|---|---|---|---|
| Sign+Submit | 2.x | `4624c883cc6d78e879871faccb1ba49d65f62b592fdd779af699851efbbe0d95` | https://stellar.expert/explorer/testnet/tx/4624c883cc6d78e879871faccb1ba49d65f62b592fdd779af699851efbbe0d95 |
| Agent | 2.x | `0d4648b533c00e3ec06a95947fc5d35ff5d5d4c598606d51fc8179e2b5c66386` | https://stellar.expert/explorer/testnet/tx/0d4648b533c00e3ec06a95947fc5d35ff5d5d4c598606d51fc8179e2b5c66386 |
| Sign+Submit | 3.x | `ff5c5653ba16e18d4dbc2e773401429258e2892d6c57724cc43dfeec53cfc3c0` | https://stellar.expert/explorer/testnet/tx/ff5c5653ba16e18d4dbc2e773401429258e2892d6c57724cc43dfeec53cfc3c0 |
| Agent | 3.x | `dea82d7b31211689a2f08b0bc561ec049c544667e19801edc92a374c59d8a1c0` | https://stellar.expert/explorer/testnet/tx/dea82d7b31211689a2f08b0bc561ec049c544667e19801edc92a374c59d8a1c0 |

Horizon (example, Agent 3.x): https://horizon-testnet.stellar.org/transactions/dea82d7b31211689a2f08b0bc561ec049c544667e19801edc92a374c59d8a1c0

## Capabilities

| Capability | Status |
|---|---|
| Payment › Build (unsigned XDR; XLM + issued) | Present; covered by suite |
| Signer refuse without a complete policy + English *why* | Present; covered by suite. Fixture `test/fixtures/signer-refuse-execution.json` is hand-written in n8n’s shape, **not** exported from a real n8n run |
| Signer Sign within policy (+ optional submit) | Present; covered by suite (fake Horizon) |
| `usableAsTool` Stellar + Signer; Trigger outside | Present in node defs; asserted by `check:controls` and the suite |
| Suite: lint → build → check:xdr → check:controls → test → scan | Green on tip CI (263 tests; scan 0 findings; skippedChecks: provenance, source on local scan) |
| Provenance publish from GHA | **0.0.3** and **0.0.4** as above |
| Clean n8n QA (2.x + 3.x) + Agent Testnet | Local QA only — see Testnet section |
| Mainnet public payment + hash | **Not done** |
| Tag **0.1.0** / D2 milestone complete | **Not claimed** |

## Packaging checks

| Check | Link / command |
|---|---|
| Scanner 0 findings (source + published file set) | Tip CI or `npm run ci` |
| Empty runtime dependencies (repo) | No `dependencies` field in `package.json` |
| Empty runtime dependencies (npm) | `npm view @elitelephant/n8n-nodes-stellar dependencies` prints nothing (checked on **0.0.4**, 2026-12-12) |
| No `Horizon.Server(` / `setTimeout(` / `setInterval(` call sites in package source | Search `nodes/`, `credentials/`, `transport/`, `bundled/` (exclude `stellar-base.js`); also asserted in CI |
| SDK license + bundle explanation | `THIRD_PARTY_NOTICES.md`, `COMPLIANCE.md` |
| Commit-message policy | Local: `git config core.hooksPath .githooks` (**required**). CI: `scripts/check-commit-msg.mjs` on `GITHUB_SHA` |
| npm pack includes `EVIDENCE.md` | Ready on tip (`package.json` `files`); first lands on registry with **0.0.5** |

## Version line

| Version | Meaning |
|---|---|
| **0.0.1** | First public npm |
| **0.0.2** | Published without provenance (no runtime `dependencies` field; does not sign) |
| **0.0.3** | Build + Sign + refuse; first GHA provenance publish |
| **0.0.4** | Registry honesty cut (status no longer denied on npm README) |
| **0.0.5** | Next publish: tip README Testnet table + `EVIDENCE.md` in the tarball (**not published yet**) |
| **0.1.0** | D2 milestone (only when agreed criteria are met) |
| **0.2.0** | Later milestone |
