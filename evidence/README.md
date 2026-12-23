# Package evidence (public tree)

Public evidence that may ship with the package repo.

| Path | Purpose |
|---|---|
| `every-ops-matrix.md` | Every-ops matrix of the 0.0.5 build candidates packed from commits `a5b21b2` and `f2af9b5` (2026-12-12), not of any published release. |
| `agent/2.x/` | Agent run of the `f2af9b5` build candidate on n8n **2.x**: reimportable `workflow.json` + `execution.json` (real OpenRouter model; community node types; `REPLACE_*` for secrets). |
| `agent/3.x/` | Same for n8n **3.x**. |
| `signer-refuse/` | Sanitized Signer refuse executions of those build candidates (incomplete policy, SEP-29, StrictSend path, source mismatch, over-budget) on **2.x** and **3.x**. |

Portable public proof is the pack commit + tarball sha256 + explorer hashes in `EVIDENCE.md` and `every-ops-matrix.md` only.

These runs are of builds packed from commits `a5b21b2` and `f2af9b5` (2026-12-12), earlier 0.0.5 build candidates, not of any published release. Later changes to `nodes/`, `credentials/` and `transport/` are not in these runs. They are checked by the unit suite and the dist suite (the same tests run on the compiled build), and partly exercised in real n8n 2.50.9 and 3.5.5 (SQLite, one process, Testnet; only the operations that `EVIDENCE.md` and CHANGELOG list for each run). A real-model Agent run of any published release is not done. The public-network (Mainnet) test payment of 2026-12-23, made with the published 0.0.8, is in the Mainnet test payment section of `EVIDENCE.md`. Stub Agent rows in `EVIDENCE.md` are history of release 0.0.4. Confirm registry status with `npm view`.
