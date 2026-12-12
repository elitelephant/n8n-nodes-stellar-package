# Evidence

Package: `@elitelephant/n8n-nodes-stellar`  
Repo: https://github.com/elitelephant/n8n-nodes-stellar-package  
npm: https://www.npmjs.com/package/@elitelephant/n8n-nodes-stellar  

Published on npm: **0.0.3** (latest, from GitHub Actions with provenance); **0.0.2**, **0.0.1** and **0.0.0-stage** (published before the Publish workflow existed, without provenance).  
Not `0.1.0`.  
Tag freeze: `v0.0.1`.

## Deliverable 1

| Evidence | Link / command |
|---|---|
| Scanner 0 findings (source + published file set) | CI on `dfa553e` (the 0.0.3 source commit): https://github.com/elitelephant/n8n-nodes-stellar-package/actions/runs/48899811505 — or `npm run ci` |
| Empty runtime dependencies (repo) | No `dependencies` field in `package.json` |
| Empty runtime dependencies (npm) | `npm view @elitelephant/n8n-nodes-stellar dependencies` prints nothing (checked on published **0.0.3**, 2026-12-11) |
| No `Horizon.Server(` / `setTimeout(` / `setInterval(` call sites in package source | Search `nodes/`, `credentials/`, `transport/`, `bundled/` (exclude `stellar-base.js`); also asserted in CI |
| SDK license + bundle explanation | `THIRD_PARTY_NOTICES.md`, `COMPLIANCE.md` |

## Deliverable 2 — in progress (0.0.3)

What **runs** in this checkout (CI / fake Horizon), not claimed as SOW §6 closed:

| Capability | Status |
|---|---|
| Payment › Build (unsigned XDR; XLM + issued) | Present; covered by suite |
| Signer refuse without a complete policy + English *why* | Present; covered by suite. The execution JSON in `test/fixtures/signer-refuse-execution.json` is hand-written in n8n's shape, **not** exported from a real n8n run |
| Signer Sign within policy (+ optional submit) | Present; covered by suite (fake Horizon) |
| `usableAsTool` Stellar + Signer; Trigger outside | Present in node defs; asserted by `check:controls` and the suite |
| Suite packaged: lint → build → check:xdr → check:controls → test → scan | Green (263 tests; scan 0 findings; skippedChecks: provenance, source) |
| Provenance publish from GHA | **0.0.3 published** by run [48899957469](https://github.com/elitelephant/n8n-nodes-stellar-package/actions/runs/48899957469) (build + publish jobs) from owner-signed commit `dfa553e`, via Trusted Publisher OIDC (no npm token). Attestation: SLSA provenance v1 (`npm view @elitelephant/n8n-nodes-stellar@0.0.3 dist.attestations`; Sigstore https://search.sigstore.dev/?logIndex=4355978248). npm `gitHead` is empty because the publish uses the packed `.tgz`; the source commit is in the attestation. Registry tarball sha256 `1fee17677c0363a6a6ef1fa1d64523b7739bbf15033729b680e6a0372d7a26bc`. Verify after install: `npm audit signatures`. An earlier run, [48899516502](https://github.com/elitelephant/n8n-nodes-stellar-package/actions/runs/48899516502), failed on the tarball path before reaching npm |
| Clean n8n QA (2.x + 3.x Docker) + Agent Testnet | **Local QA runs only**, run 2026-12-10 (20:33–20:57Z) on a local tarball labelled 0.0.3, sha256 `71e795f3…3639`, not the published `1fee1767…26bc`. The run used a scripted stub LLM and a local custom-extensions install. **Not** installed from npm and **not** the published 0.0.3 code. Live Testnet payment and Agent-path evidence for SOW §6 therefore remains open |
| Live Testnet submit hashes (exploratory Testnet runs) | 4 successful payments on Horizon Testnet (checked 2026-12-11), from local-tarball exploratory Testnet runs (**not** from the npm registry package). Explorer links: [2.x Sign+Submit](https://stellar.expert/explorer/testnet/tx/4624c883cc6d78e879871faccb1ba49d65f62b592fdd779af699851efbbe0d95), [2.x Agent path](https://stellar.expert/explorer/testnet/tx/0d4648b533c00e3ec06a95947fc5d35ff5d5d4c598606d51fc8179e2b5c66386), [3.x Sign+Submit](https://stellar.expert/explorer/testnet/tx/ff5c5653ba16e18d4dbc2e773401429258e2892d6c57724cc43dfeec53cfc3c0), [3.x Agent path](https://stellar.expert/explorer/testnet/tx/dea82d7b31211689a2f08b0bc561ec049c544667e19801edc92a374c59d8a1c0) |
| Mainnet public payment + hash | **Not done** |
| Tag **0.1.0** / D2 complete | **Not claimed** |

Published **0.0.2** does not sign; its npm description says signing is deferred.

### Attestation commit after history rewrite

The npm **0.0.3** provenance attestation records `gitCommit` `dfa553ec4cadaaa82f58f2763e94d0018f9967f5`. That commit remains reachable on branch `archive/pre-h2-rewrite-eab52fd`. After the message-only rewrite of `main`, the equivalent commit on current `main` is `56c0d5e05cfa7f56923f0b2e287ff85bc7e928d0` (same tree; rewritten commit message only).

## Version line

| Version | Meaning |
|---|---|
| **0.0.1** | First public npm + D1 evidence freeze (`v0.0.1`) |
| **0.0.2** | Published without provenance (no runtime `dependencies` field; does not sign) |
| **0.0.3** | Latest **published**: Build + Sign + refuse; first version published from GitHub Actions with provenance. Its bundled README and COMPLIANCE still say "not published" / "`publish.yml` stays `if: false`" (written before the publish); corrected in the repo after 0.0.3 |
| **0.0.x** | Further patches before D2 close |
| **0.1.0** | D2 milestone (only when SOW PDF §6 rows are met) |
| **0.2.0** | D3 milestone |
| **0.3.0+** | Follow-on after the sprint scope |
