# Package evidence (public tree)

Public evidence that may ship with the package repo.

| Path | Purpose |
|---|---|
| `every-ops-matrix.md` | Every-ops matrix of the 0.0.5 build candidates packed from commits `a5b21b2` and `f2af9b5` (2026-12-12), not of any published release. |
| `agent/2.x/` | AI Agent run of the published **0.0.9**, installed from npm, on n8n **2.50.9** (2026-12-23, Testnet): reimportable `workflow.json` + `execution.json` (real model `x-ai/grok-4.7` through OpenRouter; community node types; `REPLACE_*` for ids and credentials). Hash `59c50425aa9d3e49b6feefbe48aa4faada560744ff805eb2904ae86320e41838`. |
| `agent/3.x/` | Same on n8n **3.5.5**. Hash `7a2b0eb6f34288181b73f9bf43836b72b12bf75c7c7232df326e231440501dad`. |
| `signer-refuse/` | Sanitized Signer refuse executions of those build candidates (incomplete policy, SEP-29, StrictSend path, source mismatch, over-budget) on **2.x** and **3.x**. |

Portable public proof is the pack commit + tarball sha256 + explorer hashes in `EVIDENCE.md` and `every-ops-matrix.md` only.

The `every-ops-matrix.md` and `signer-refuse/` runs are of builds packed from commits `a5b21b2` and `f2af9b5` (2026-12-12), earlier 0.0.5 build candidates, not of any published release. Later changes to `nodes/`, `credentials/` and `transport/` are not in these runs. They are checked by the unit suite and the dist suite (the same tests run on the compiled build), and partly exercised in real n8n 2.50.9 and 3.5.5 (SQLite, one process, Testnet; only the operations that `EVIDENCE.md` and CHANGELOG list for each run). The `agent/` runs are of the published 0.0.9 from npm, with a real model; their source, destination, amount and memo are in the Release 0.0.9 section of `EVIDENCE.md`. They replaced the earlier real-model runs of the `f2af9b5` build candidate (`openai/gpt-4o-mini`), which stay in the repository's git history and in `EVIDENCE.md` as history. The public-network (Mainnet) test payment of 2026-12-23, made with the published 0.0.8, is in the Mainnet test payment section of `EVIDENCE.md`. Stub Agent rows in `EVIDENCE.md` are history of release 0.0.4. Confirm registry status with `npm view`.
