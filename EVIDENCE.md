# Evidence

Package: `@elitelephant/n8n-nodes-stellar`  
Repo: https://github.com/elitelephant/n8n-nodes-stellar-package  
Tag: `v0.0.1` (Deliverable 1 freeze; see version line below)

## Deliverable 1

| Evidence | Link / command |
|---|---|
| Scanner 0 findings (source + published file set) | CI: https://github.com/elitelephant/n8n-nodes-stellar-package/actions/runs/48420377213 — or `npm ci && npm run build && npm run scan` |
| Empty `dependencies` (repo) | `"dependencies": {}` in `package.json` |
| Empty `dependencies` (npm) | `npm view @elitelephant/n8n-nodes-stellar dependencies` — **pending first npm publish of this version** (no shortcut: the SOW asks for the registry, not only the repo) |
| No `Horizon.Server(` / `setTimeout(` / `setInterval(` call sites in package source | Search `nodes/`, `credentials/`, `transport/`, `bundled/` (exclude `stellar-base.js`); also asserted in CI |
| SDK license + bundle explanation | `THIRD_PARTY_NOTICES.md`, `COMPLIANCE.md` |

## Version line

SOW deliverables are **1–3** (no “D4” in the submitted SOW). Mapping used here:

| Version | Meaning |
|---|---|
| **0.0.1** | D1 freeze (this tag): packaging + transport + public CI evidence |
| **0.0.x** | Patches while SDF / reviewers send observations, still before D2 close |
| **0.1.0** | D2: npm provenance publish path settled, suite/evidence for Testnet + public-network proof + tool/policy paths as scoped |
| **0.2.0** | D3: portal/docs/evidence pack / next-step write-up as scoped |
| **0.3.0+** | Follow-on after the sprint SOW (only if you treat that as a further milestone) |
