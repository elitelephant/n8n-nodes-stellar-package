# Evidence

Package: `@elitelephant/n8n-nodes-stellar`  
Repo: https://github.com/elitelephant/n8n-nodes-stellar-package  
npm: https://www.npmjs.com/package/@elitelephant/n8n-nodes-stellar  

## Tip vs published npm (canonical)

| Surface | Version / note |
|---|---|
| GitHub tip | **0.0.5** in `package.json` (this cut). Includes Signer/Build remediation (dry policy → SEP-29 → sign; StrictSend same-asset; wallet source guards; Build Horizon pin + `minTime` slack) plus docs scrub. README lists four Testnet explorer links from prior registry QA. `package.json` `files` includes `EVIDENCE.md`, `CREDENTIALS.md`, `AGENTS.md`, and `docs/next-steps.md`. |
| npm `latest` | **0.0.4** (2026-12-12). Provenance: run [48996678638](https://github.com/elitelephant/n8n-nodes-stellar-package/actions/runs/48996678638). Tarball sha256 `006875cb6b567b01505cf491a69cb0478a404377b376883d85cffea82422d84f`. Attestation source commit tagged `attestation-0.0.4-source`. That tarball’s README has a relative `EVIDENCE.md` pointer only (no explorer links; `EVIDENCE.md` was not in `files` yet). |
| Next publish | **0.0.5** — this tip. Not published yet. |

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

## Testnet transactions (from npm registry `0.0.4`)

Four successful Horizon Testnet payments (2026-12-12) on clean n8n with `@elitelephant/n8n-nodes-stellar@0.0.4` installed via the community-packages API (**not** `N8N_CUSTOM_EXTENSIONS`). Credential tests OK. Horizon `successful: true` re-checked the same day. These hashes are **prior registry `0.0.4` only** — they are not a tip-pack every-operations matrix and not a tip-pack Agent certificate of authenticity.

| Path | n8n | Hash | Explorer |
|---|---|---|---|
| Sign+Submit | 2.50.9 | `f7b678c50e06f5bf8c67095f3bc6997ba3fc23c23c2ec49c561a216af2e59efa` | https://stellar.expert/explorer/testnet/tx/f7b678c50e06f5bf8c67095f3bc6997ba3fc23c23c2ec49c561a216af2e59efa |
| Agent | 2.50.9 | `3a231fdd355c31e1bff0da5111ae664ff070e11271425625031b8bb876b56fce` | https://stellar.expert/explorer/testnet/tx/3a231fdd355c31e1bff0da5111ae664ff070e11271425625031b8bb876b56fce |
| Sign+Submit | 3.5.5 | `9d716318f7168e2af6639986b917646deece24c4237ae7fd14113dc7d66c1077` | https://stellar.expert/explorer/testnet/tx/9d716318f7168e2af6639986b917646deece24c4237ae7fd14113dc7d66c1077 |
| Agent | 3.5.5 | `7f23f137bc182473640a2d3a2913accf154b4350d7fd202ad267cf2d97c31541` | https://stellar.expert/explorer/testnet/tx/7f23f137bc182473640a2d3a2913accf154b4350d7fd202ad267cf2d97c31541 |

**Earlier exploratory set (2026-12-10, local tarball spike — not registry):** older local spike hashes without the `npm-registry` suffix. Do not treat those as “from npm”.

**Mainnet:** not done (no public-network payment this campaign).

## Capabilities

| Capability | Status |
|---|---|
| Payment › Build (unsigned XDR; XLM + issued) | Present; asserted in the suite. Tip also pins Horizon passphrase and sets Build `minTime` slack (not yet re-run on clean n8n tip-pack). |
| Signer refuse without a complete policy + English *why* | Present; suite + real n8n export on **npm `0.0.4`** (2.50.9 Agent tool path). Fixture `test/fixtures/signer-refuse-execution.json` updated 2026-12-12 from that registry QA. |
| Signer Sign within policy (+ optional submit) | Present; suite (fake Horizon) + live Testnet from **npm `0.0.4`** (see table). Tip order is dry policy → SEP-29 → commit+sign; tip-pack live re-run **not yet**. |
| `usableAsTool` Stellar + Signer; Trigger outside | Present in node defs; asserted by `check:controls` and the suite. Live Agent tools on 2.x+3.x recorded for **npm `0.0.4` only**. |
| Suite: lint → build → check:xdr → check:controls → test → scan | Passes on tip when `npm run ci` is run (local tip includes remediation tests; local scan still lists skippedChecks: provenance, source). |
| Provenance publish from GHA | **0.0.3** and **0.0.4** as above |
| Every-operations matrix on tip-pack (2.x + 3.x) | **Not yet** (Integrador / later pass). Do not treat the four `0.0.4` hashes as a full matrix. |
| Agent real CoA on tip-pack (in-repo workflow + execution) | **Not yet** (prior Agent hashes above are npm `0.0.4` only). |
| Clean n8n QA (2.x + 3.x) + Agent Testnet **from npm** | Recorded for **`0.0.4`** registry install — see Testnet section. Tip `0.0.5` remediations not re-run on clean n8n here. |
| Mainnet public payment + hash | **Not done** |
| Tag **0.1.0** / D2 milestone complete | **Not claimed** (Mainnet still open; tip every-ops / Agent CoA open) |

## Packaging checks

| Check | Link / command |
|---|---|
| Scanner 0 findings (source + published file set) | Tip CI or `npm run ci` |
| Empty runtime dependencies (repo) | No `dependencies` field in `package.json` |
| Empty runtime dependencies (npm) | `npm view @elitelephant/n8n-nodes-stellar dependencies` prints nothing (checked on **0.0.4**, 2026-12-12) |
| No `Horizon.Server(` / `setTimeout(` / `setInterval(` call sites in package source | Search `nodes/`, `credentials/`, `transport/`, `bundled/` (exclude `stellar-base.js`); also asserted in CI |
| SDK license + bundle explanation | `THIRD_PARTY_NOTICES.md`, `COMPLIANCE.md` |
| Commit-message policy | Local: `git config core.hooksPath .githooks` (**required**). CI: `scripts/check-commit-msg.mjs` on `GITHUB_SHA` |
| npm pack includes `EVIDENCE.md` (+ credential/agent/next-steps docs) | Listed in tip `package.json` `files`; first lands on registry with **0.0.5** |

## Version line

| Version | Meaning |
|---|---|
| **0.0.1** | First public npm |
| **0.0.2** | Published without provenance (no runtime `dependencies` field; does not sign) |
| **0.0.3** | Build + Sign + refuse; first GHA provenance publish |
| **0.0.4** | Registry honesty cut (status no longer denied on npm README) |
| **0.0.5** | Tip: Signer/Build remediation + docs scrub; Testnet table still from npm `0.0.4` QA; `EVIDENCE.md` in the pack (**not published yet**) |
| **0.1.0** | D2 milestone (only when agreed criteria are met) |
| **0.2.0** | Later milestone |
