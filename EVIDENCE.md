# Evidence

Package: `@elitelephant/n8n-nodes-stellar`  
Repo: https://github.com/elitelephant/n8n-nodes-stellar-package  
npm: https://www.npmjs.com/package/@elitelephant/n8n-nodes-stellar  

## Version and npm status

| Surface | Version / note |
|---|---|
| `package.json` | **0.0.7**. Fixes the 0.0.4 migration command only: `scripts/migrate-trigger-type.mjs` now leaves Stellar typeVersion 3 nodes alone (CHANGELOG 0.0.7). The nodes are unchanged from 0.0.6; the rows below still describe them. |
| Previous release | **0.0.6** (2026-12-19T01:05:47Z). Provenance publish from run [50422342229](https://github.com/elitelephant/n8n-nodes-stellar-package/actions/runs/50422342229), commit `9e71b9a`. Tarball sha256 `de3af7bfddc5c111a728e8c1a4afe35543dc0600bf30362e3003ff5ddead8f00` (npm pack of the registry tarball, 2026-12-19). n8n's scanner on the registry package passed all security checks with no warnings. Before 0.0.6: **0.0.5** (2026-12-17T18:54:02Z). Provenance: run [50130314299](https://github.com/elitelephant/n8n-nodes-stellar-package/actions/runs/50130314299), commit `af723ab`. Tarball sha256 `c702171e8d389b7e2408848468e4e4ee8f36fa16f0cd3c8a9f98767ed1532ac8`. |
| What npm serves | Confirm with `npm view @elitelephant/n8n-nodes-stellar version` — do not trust a publish-status sentence inside a packed tarball. |

Do not infer registry status from the README alone; use this file and `npm view`.

## Registry

| Version | Notes |
|---|---|
| **0.0.7** | This version. Confirm what npm serves with `npm view`. |
| **0.0.6** | Previous release (2026-12-19). GHA Trusted Publisher + SLSA provenance; run [50422342229](https://github.com/elitelephant/n8n-nodes-stellar-package/actions/runs/50422342229). |
| **0.0.5** | Earlier release (2026-12-17). GHA Trusted Publisher + SLSA provenance; run [50130314299](https://github.com/elitelephant/n8n-nodes-stellar-package/actions/runs/50130314299). |
| **0.0.4** | Earlier release (2026-12-12). GHA Trusted Publisher + SLSA provenance (`npm view @elitelephant/n8n-nodes-stellar@0.0.4 dist.attestations`; Sigstore https://search.sigstore.dev/?logIndex=4371523178). |
| **0.0.3** | Prior provenance publish (2026-12-11). Tarball sha256 `1fee17677c0363a6a6ef1fa1d64523b7739bbf15033729b680e6a0372d7a26bc`. Sigstore https://search.sigstore.dev/?logIndex=4355978248. Run [48899957469](https://github.com/elitelephant/n8n-nodes-stellar-package/actions/runs/48899957469). Attestation `gitCommit` `dfa553ec4cadaaa82f58f2763e94d0018f9967f5` kept via tag `attestation-0.0.3-source`. Bundled README inside that tarball still said “not published” — superseded by **0.0.4**. |
| **0.0.2** | Published without provenance; does not sign. |
| **0.0.1** | First public npm; tag `v0.0.1`. |
| **0.0.0-stage** | Earlier stage cut. |

Not `0.1.0`.

## Every-ops runs of the 0.0.5 build candidates (not the published 0.0.5 code)

Local packs (`local-tip-tarball-custom-extensions`) of `@elitelephant/n8n-nodes-stellar@0.0.5` build candidates, exercised on clean n8n **2.x** and **3.x** on 2026-12-12. Matrix source of truth: [`evidence/every-ops-matrix.md`](evidence/every-ops-matrix.md). Label: **local-tip-verification** — do **not** treat as registry Agent verification, as published npm PASS, or as a run of the published 0.0.5 code.

Pack commits: core every-ops rows were packed from `a5b21b25a67cb6601a8876f0fe3ef3e37b552b3c`; optional refuse rows and Agent verification were re-packed from `f2af9b59075769fac667b5c3f74c808d7903f51c` (tarball sha256 `95b29b4580485f427177358b3a0e60598dd9d02dff95eea04f4261a881852dc8`). Portable public proof is pack commit + tarball sha256 + explorer hashes in this section and `evidence/every-ops-matrix.md` only.

**Runs stop at** pack commit `f2af9b59075769fac667b5c3f74c808d7903f51c` (tarball sha256 `95b29b4580485f427177358b3a0e60598dd9d02dff95eea04f4261a881852dc8`). Later commits changed `nodes/`, `credentials/` and `transport/`; those changes are not in these runs. They are covered by the unit suite, the dist suite (the same tests run on the compiled build) and runs in real n8n 2.50.9 and 3.5.5 (SQLite, one process, mock AI model, Testnet). A real-model Agent run of the published 0.0.5 and a public-network payment are not done.

SEP-29 Horizon account lookup: HTTP **404** on a payment destination **refuses** Sign/Submit (same as Build requiring an existing G account), so a later `memo_required` account cannot skip the memo check. `createAccount` destinations are omitted from SEP-29 probes (they cannot exist on Horizon yet).

### PASS summary (hashes / read-only)

| Op | 2.x | 3.x |
|---|---|---|
| get-account | PASS (read-only) | PASS (read-only) |
| get-payments | PASS (read-only) | PASS (read-only) |
| get-fee-stats | PASS (read-only) | PASS (read-only) |
| build-payment | unsigned Build hash `f7d143cb745119fa8b4d9a6fb25060581399ea35fd9821f008d37336222f47f8` (not submitted) | unsigned Build hash `d7a6becec32bc8b4058a4aaeadf78294aead7a6de492b81083878ac59c735a45` (not submitted) |
| check-paid | `ebf70c9fa2d9abe06e3df5b8780a651b748d5959c7bd2f62ec3fe535e12dd078` | `090d4a26b6f760277b0c7f1363a443e34f13918e7e5425b651d8545095726008` |
| get-transaction | `ebf70c9fa2d9abe06e3df5b8780a651b748d5959c7bd2f62ec3fe535e12dd078` | `090d4a26b6f760277b0c7f1363a443e34f13918e7e5425b651d8545095726008` |
| sign-submit-within-policy | `ebf70c9fa2d9abe06e3df5b8780a651b748d5959c7bd2f62ec3fe535e12dd078` | `090d4a26b6f760277b0c7f1363a443e34f13918e7e5425b651d8545095726008` |
| submit-only | `57e3403d4e6eaeaa468b736d356f25d82f394405b62c699875391f2075590a01` | `649acb774c47669db8cfdacad13518fefdc7e31c09dfdba7e4a820bf9958cf41` |
| sign-no-submit | `49aea60aa95cfe943d872b5a5240f1d7478e823ef9cb92f330303ce742f68995` | `6a0a1de5bd5ec074b57080559a8584f7aca0710f33faf9cc23545247beab650e` |
| signer-refuse-incomplete-policy | PASS (refuse-why) | PASS (refuse-why) |
| signer-refuse-sep29 | PASS (refuse-why; Testnet `memo_required` dest `GAI2TCYOKXFVHLSQZLCMPENLNJSU4OZC6RBMNDPIO5KPVFGF53JQSKCT`) | PASS (same why) |
| signer-refuse-path | PASS (refuse-why; StrictSend cross-asset) | PASS (same why) |
| signer-refuse-source | PASS (refuse-why; op.source ≠ wallet G) | PASS (same why) |
| signer-refuse-budget | PASS (refuse-why; amount over Maximum Amounts) | PASS (same why) |
| trigger-poll | `f00525b6e83f65746c205a1148235e51da28605f51fa7dea66fa8499640702af` | `7f8b18950856db077455e7e311dbb507bc90afd6a9becad2635acbad0b1b2e36` |

Explorer (Testnet): `https://stellar.expert/explorer/testnet/tx/<hash>` for **submitted** payment hashes above. **build-payment** rows are unsigned Build envelope hashes (not on-chain; no explorer). Refuse rows have no payment hash (Sign blocked before signature / submit). Portable refuse executions: [`evidence/signer-refuse/`](evidence/signer-refuse/).

### Agent runs on the f2af9b5 build candidate (real OpenRouter model)

Local pack (`local-tip-tarball-custom-extensions`) of the `@elitelephant/n8n-nodes-stellar@0.0.5` build candidate, pack commit `f2af9b59075769fac667b5c3f74c808d7903f51c`, tarball sha256 `95b29b4580485f427177358b3a0e60598dd9d02dff95eea04f4261a881852dc8`. Real LLM via **OpenRouter** model `openai/gpt-4o-mini` (no stub/mock-llm). Agent used Stellar + Signer tools → Build / Sign / Submit on Testnet within policy. Label: **local-tip-verification** — not npm-registry PASS, and not a run of the published 0.0.5 code.

| Channel | n8n | Hash | In-repo evidence |
|---|---|---|---|
| 2.x | 2.50.9 | `75f5f8ba268c90b5ced3f16d65499b0a7a28a8620b4a89ca5540eb49a9f475d0` | [`evidence/agent/2.x/`](evidence/agent/2.x/) (`workflow.json` + `execution.json`, `REPLACE_*` placeholders) |
| 3.x | 3.5.5 | `5c49927029557e42652fb3063c8eb7462fc9acd1f0a9de193219bd4e47e2d4eb` | [`evidence/agent/3.x/`](evidence/agent/3.x/) (`workflow.json` + `execution.json`, `REPLACE_*` placeholders) |

Explorer: `https://stellar.expert/explorer/testnet/tx/<hash>`. Horizon Testnet confirmed `successful=true` for both hashes (2026-12-12).

### Out of this matrix

- **Mainnet:** **Not done**.

## Not tested

- Queue mode (n8n with workers).
- Postgres (the n8n runs used SQLite).
- The upgrade from a running, published 0.0.4 install, end to end: the Trigger resuming from its stored position, and the publish path of the migration script.
- The public network (Mainnet): no payment.
- A real AI model on the published 0.0.5 code.
- n8n versions other than 2.50.9 and 3.5.5.

## Prior registry Testnet (npm `0.0.4` only)

Four Horizon Testnet payments (2026-12-12) on clean n8n with `@elitelephant/n8n-nodes-stellar@0.0.4` via community-packages (**not** a local pack). Kept for history. The two **Agent** rows below used a **stub** model — the real-model Agent runs (on a 0.0.5 build candidate) are in the OpenRouter section above.

| Path | n8n | Hash | Explorer |
|---|---|---|---|
| Sign+Submit | 2.50.9 | `f7b678c50e06f5bf8c67095f3bc6997ba3fc23c23c2ec49c561a216af2e59efa` | https://stellar.expert/explorer/testnet/tx/f7b678c50e06f5bf8c67095f3bc6997ba3fc23c23c2ec49c561a216af2e59efa |
| Agent (stub; previous release 0.0.4) | 2.50.9 | `3a231fdd355c31e1bff0da5111ae664ff070e11271425625031b8bb876b56fce` | https://stellar.expert/explorer/testnet/tx/3a231fdd355c31e1bff0da5111ae664ff070e11271425625031b8bb876b56fce |
| Sign+Submit | 3.5.5 | `9d716318f7168e2af6639986b917646deece24c4237ae7fd14113dc7d66c1077` | https://stellar.expert/explorer/testnet/tx/9d716318f7168e2af6639986b917646deece24c4237ae7fd14113dc7d66c1077 |
| Agent (stub; previous release 0.0.4) | 3.5.5 | `7f23f137bc182473640a2d3a2913accf154b4350d7fd202ad267cf2d97c31541` | https://stellar.expert/explorer/testnet/tx/7f23f137bc182473640a2d3a2913accf154b4350d7fd202ad267cf2d97c31541 |

**Earlier exploratory set (2026-12-10, local tarball — not registry):** older local hashes without the `npm-registry` suffix. Do not treat those as “from npm”.

**Mainnet:** not done (no public-network payment this campaign).

## Capabilities

| Capability | Status |
|---|---|
| Payment › Build (unsigned XDR; XLM + issued) | Present; suite + every-ops on 0.0.5 build candidates (2.x + 3.x). |
| Signer refuse without a complete policy + English *why* | Present; suite + every-ops on 0.0.5 build candidates (2.x + 3.x). Fixture `test/fixtures/signer-refuse-execution.json` is a sanitized CI shape from a `0.0.4` Agent-tool refuse — not a real-model Agent run. |
| Signer Sign within policy (+ optional submit) | Present; suite + every-ops on 0.0.5 build candidates (2.x + 3.x). |
| `usableAsTool` Stellar + Signer; Trigger outside | Present in node defs; asserted by `check:controls` and the suite. Live Agent tools with a real model: **PASS** on the `f2af9b5` build candidate (OpenRouter `openai/gpt-4o-mini`, both channels); not run on the published 0.0.5 code. The `0.0.4` Agent hashes used a stub model. |
| Suite: build → lint → n8n-node lint → check:xdr → check:controls → test → test:dist → check:scripts → scan | Result: see the CI run linked at the release tag (a local scan lists skippedChecks: provenance, source). |
| Provenance publish from GHA | **0.0.3** and **0.0.4** as above |
| Every-operations matrix on 0.0.5 build candidates (2.x + 3.x) | **local-tip-verification PASS** for exercised ops including sign-no-submit and SEP-29 / StrictSend-path / source / budget refuses — see table above and `evidence/every-ops-matrix.md`. Not registry PASS; not a run of the published 0.0.5 code. |
| Agent real-model run on the `f2af9b5` build candidate (in-repo workflow + execution) | **local-tip-verification PASS** both channels — `evidence/agent/{2.x,3.x}/` (community node types for reimport). Not registry PASS; not a run of the published 0.0.5 code. |
| Signer refuse portable executions | **local-tip-verification** on 0.0.5 build candidates — `evidence/signer-refuse/{incomplete-policy,sep29,path,source,budget}/{2.x,3.x}/`. |
| Clean n8n QA (2.x + 3.x) + Agent Testnet **from npm** | Install from npm recorded for **`0.0.4`** only (stub Agent rows). An install of the published 0.0.5 from npm is not recorded here. |
| Mainnet public payment + hash | **Not done** |
| Tag **0.1.0** / D2 milestone complete | **Not claimed** (Mainnet still open) |

## Packaging checks

| Check | Link / command |
|---|---|
| Scanner result (source + published file set) | See the CI run linked at the release tag |
| Bundled SDK version | 17.5.0. Deviation from the SOW (Deliverable 1 pins the bundled SDK at 17.1.0): this package bundles 17.5.0. Pending SDF; to be raised with SDF when the evidence is sent. |
| Empty runtime dependencies (repo) | No `dependencies` field in `package.json` |
| Empty runtime dependencies (npm) | `npm view @elitelephant/n8n-nodes-stellar dependencies` prints nothing (checked on **0.0.4**, 2026-12-12) |
| No `Horizon.Server(` / `setTimeout(` / `setInterval(` call sites in package source | Search `nodes/`, `credentials/`, `transport/`, `bundled/` (exclude `stellar-base.js`); also asserted in CI |
| SDK license + bundle explanation | `THIRD_PARTY_NOTICES.md`, `COMPLIANCE.md` |
| Commit-message policy | Local: `git config core.hooksPath .githooks` (**required**). CI: `scripts/check-commit-msg.mjs` on `GITHUB_SHA` |
| npm pack includes `EVIDENCE.md` (+ credential/agent/next-steps docs + `evidence/**`) | Listed in `package.json` `files`; first shipped with **0.0.5** |

## Version line

| Version | Meaning |
|---|---|
| **0.0.1** | First public npm |
| **0.0.2** | Published without provenance (no runtime `dependencies` field; does not sign) |
| **0.0.3** | Build + Sign + refuse; first GHA provenance publish |
| **0.0.4** | Registry honesty cut (status no longer denied on npm README) |
| **0.0.5** | Signer/Build controls + docs scrub; every-ops (incl. optional refuses) and real-model Agent runs (OpenRouter, 2.x + 3.x) on earlier 0.0.5 build candidates, not on the published code; Mainnet still open. Confirm registry with `npm view`. |
| **0.0.6** | Parameter layout: optional fields in Additional Fields / Options on new node versions (Stellar 3, Signer 2); saved nodes keep the 0.0.5 layout. Behaviour unchanged |
| **0.0.7** | Migration command leaves Stellar typeVersion 3 nodes alone; nodes unchanged from 0.0.6 |
| **0.1.0** | D2 milestone (only when agreed criteria are met) |
| **0.2.0** | Later milestone |
