# Package evidence (public tree)

Public evidence that may ship with the package repo.

| Path | Purpose |
|---|---|
| `every-ops-matrix.md` | Every-ops matrix for **0.0.5** pre-release local tip pack (not npm-registry PASS). |
| `agent/2.x/` | Agent verification on local tip pack + n8n **2.x**: reimportable `workflow.json` + `execution.json` (real OpenRouter model; community node types; `REPLACE_*` for secrets). |
| `agent/3.x/` | Same for n8n **3.x**. |
| `signer-refuse/` | Sanitized local tip Signer refuse executions (incomplete policy, SEP-29, StrictSend path, source mismatch, over-budget) on **2.x** and **3.x**. |

Portable public proof is tip SHA + tarball sha256 + explorer hashes in `EVIDENCE.md` and `every-ops-matrix.md` only.

Agent local tip verification: **PASS** both channels (real model). Stub Agent rows in `EVIDENCE.md` are prior-registry history only. Do not claim Mainnet. Confirm registry status with `npm view`; local tip verification is not automatically npm-registry PASS.
