# Package evidence (public tree)

Public, Integrador-facing evidence that may ship with the package repo.

| Path | Purpose |
|---|---|
| `every-ops-matrix.md` | WS4 every-ops matrix for **tip-candidate 0.0.5** (local `npm pack`, not npm-registry PASS). |
| `agent/2.x/` | WS5 Agent CoA on tip-pack + n8n **2.x**: reimportable `workflow.json` + `execution.json` (real OpenRouter model; `REPLACE_*` for secrets). |
| `agent/3.x/` | Same for n8n **3.x**. |

Private sanitized execution detail stays under Instaward `qa-lote6/` (not this folder).

Agent tip-candidate CoA: **PASS** both channels (real model). Stub Agent rows in `EVIDENCE.md` are demoted history only. Do not claim Mainnet. Do not claim npm-registry PASS for tip `0.0.5`.
