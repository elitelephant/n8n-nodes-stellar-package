# Evidence

Package: `@elitelephant/n8n-nodes-stellar`  
Repo: https://github.com/elitelephant/n8n-nodes-stellar-package  
Tag: `v0.0.1` (Deliverable 1 freeze; see version line below)  
npm: https://www.npmjs.com/package/@elitelephant/n8n-nodes-stellar

## Deliverable 1

| Evidence | Link / command |
|---|---|
| Scanner 0 findings (source + published file set) | CI: https://github.com/elitelephant/n8n-nodes-stellar-package/actions/runs/48420377213 — or `npm ci && npm run build && npm run scan` |
| Empty `dependencies` (repo) | No `dependencies` field in `package.json` (`npm pkg get dependencies` prints `{}` for a missing field) |
| Empty `dependencies` (npm) | `npm view @elitelephant/n8n-nodes-stellar dependencies` → `{}` (measured 2026-12-09 on `@elitelephant/n8n-nodes-stellar@0.0.1`) |
| No `Horizon.Server(` / `setTimeout(` / `setInterval(` call sites in package source | Search `nodes/`, `credentials/`, `transport/`, `bundled/` (exclude `stellar-base.js`); also asserted in CI |
| SDK license + bundle explanation | `THIRD_PARTY_NOTICES.md`, `COMPLIANCE.md` |

## Version line

SOW deliverables are **1–3** (no “D4” in the submitted SOW). Mapping used here:

| Version | Meaning |
|---|---|
| **0.0.1** | D1 freeze (this tag): packaging + transport + public CI evidence + npm empty deps |
| **0.0.x** | Patches while SDF / reviewers send observations, still before D2 close |
| **0.1.0** | D2: provenance publish path, Testnet + public-network proof + tool/policy paths as scoped |
| **0.2.0** | D3: portal/docs/evidence pack / next-step write-up as scoped |
| **0.3.0+** | Follow-on after the sprint SOW (only if you treat that as a further milestone) |
