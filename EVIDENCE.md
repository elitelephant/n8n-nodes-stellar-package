# Evidence

Package: `@elitelephant/n8n-nodes-stellar`  
Repo: https://github.com/elitelephant/n8n-nodes-stellar-package  
npm: https://www.npmjs.com/package/@elitelephant/n8n-nodes-stellar  

Published on npm: **0.0.1** (empty runtime deps verified).  
Repo tip: **0.0.2** (not published yet).  
Tag freeze: `v0.0.1`.

## Deliverable 1

| Evidence | Link / command |
|---|---|
| Scanner 0 findings (source + published file set) | CI tip: https://github.com/elitelephant/n8n-nodes-stellar-package/actions/runs/48426134787 — or `npm ci && npm run build && npm run scan` |
| Empty runtime dependencies (repo) | No `dependencies` field in `package.json` |
| Empty runtime dependencies (npm) | `npm view @elitelephant/n8n-nodes-stellar dependencies` → `{}` (on published **0.0.1**) |
| No `Horizon.Server(` / `setTimeout(` / `setInterval(` call sites in package source | Search `nodes/`, `credentials/`, `transport/`, `bundled/` (exclude `stellar-base.js`); also asserted in CI |
| SDK license + bundle explanation | `THIRD_PARTY_NOTICES.md`, `COMPLIANCE.md` |

## Version line

| Version | Meaning |
|---|---|
| **0.0.1** | First public npm + D1 evidence freeze (`v0.0.1`) |
| **0.0.x** | Patches / observation fixes before D2 close |
| **0.1.0** | D2 milestone |
| **0.2.0** | D3 milestone |
| **0.3.0+** | Follow-on after the sprint scope |
