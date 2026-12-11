# Evidence

Package: `@elitelephant/n8n-nodes-stellar`  
Repo: https://github.com/elitelephant/n8n-nodes-stellar-package  
npm: https://www.npmjs.com/package/@elitelephant/n8n-nodes-stellar  

Published on npm: **0.0.2** (latest) and **0.0.1**.  
This checkout: **0.0.3** local (not published; not `0.1.0`).  
Tag freeze: `v0.0.1`.

## Deliverable 1

| Evidence | Link / command |
|---|---|
| Scanner 0 findings (source + published file set) | CI: https://github.com/elitelephant/n8n-nodes-stellar-package/actions/workflows/ci.yml — or `npm ci && npm run build && npm run scan` |
| Empty runtime dependencies (repo) | No `dependencies` field in `package.json` |
| Empty runtime dependencies (npm) | `npm view @elitelephant/n8n-nodes-stellar dependencies` prints nothing (on published **0.0.2**) |
| No `Horizon.Server(` / `setTimeout(` / `setInterval(` call sites in package source | Search `nodes/`, `credentials/`, `transport/`, `bundled/` (exclude `stellar-base.js`); also asserted in CI |
| SDK license + bundle explanation | `THIRD_PARTY_NOTICES.md`, `COMPLIANCE.md` |

## Deliverable 2 — in progress (local 0.0.3)

What **runs** in this checkout (CI / fake Horizon), not claimed as SOW §6 closed:

| Capability | Status |
|---|---|
| Payment › Build (unsigned XDR; XLM + issued) | Present; covered by suite |
| Signer refuse without policy (1D+B) + English *why* | Present; covered by suite |
| Signer Sign within policy (+ optional submit) | Present; covered by suite (fake Horizon) |
| `usableAsTool` Stellar + Signer; Trigger outside | Present in node defs (QA path still open) |
| Suite packaged: lint → build → check:xdr → check:controls → test → scan | Green locally (263 tests; scan 0 findings; skippedChecks: provenance, source) |
| Provenance publish from GHA | **OFF** (`publish.yml` `if: false`; not enabled; wait audit + full gate phrase) |
| Clean n8n QA (2.x npm + 3.x Docker) + Agent Testnet | **Partial:** spike Docker 2.50.9+3.5.5 linear Sign+Submit OK; **Agent 3.1 on 2.x and 3.x** + mock LLM stub → Testnet OK (local tarball). **Not** npm-registry. CoA S5 “from npm” still **BLOCKED** (publish wait) |
| Live Testnet submit hash | **Present** under Instaward `qa-lote6/{2.x,3.x}/hashes/` (linear Sign+Submit + Agent path; public key + hashes only; seed in `.secrets/` mode 600, never in docs) |
| Mainnet public payment + hash | **Not done** (Lote 7) |
| Tag **0.1.0** / D2 complete | **Not claimed** |

Published **0.0.2** description on npm still says signing deferred; do not treat npm install of 0.0.2 as the local 0.0.3 Sign/Build cut.

## Version line

| Version | Meaning |
|---|---|
| **0.0.1** | First public npm + D1 evidence freeze (`v0.0.1`) |
| **0.0.2** | Latest **published** npm (no runtime `dependencies` field; signing deferred on that cut) |
| **0.0.3** | Local only: Build + Sign + refuse; not published; not `0.1.0` |
| **0.0.x** | Further patches before D2 close |
| **0.1.0** | D2 milestone (only when SOW PDF §6 rows are met) |
| **0.2.0** | D3 milestone |
| **0.3.0+** | Follow-on after the sprint scope |
