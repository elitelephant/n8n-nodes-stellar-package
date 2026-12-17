# Signer refuse evidence (0.0.5 build candidate)

Sanitized Signer refuse executions for reimport, run on 0.0.5 build candidates of 2026-12-12 (pack commit below; per-row commits in `../every-ops-matrix.md`), not on the published 0.0.5 code.

| Path | Op |
|---|---|
| `incomplete-policy/{2.x,3.x}/` | Empty policy refuse |
| `sep29/{2.x,3.x}/` | SEP-29 `memo_required` refuse |
| `path/{2.x,3.x}/` | StrictSend cross-asset refuse |
| `source/{2.x,3.x}/` | Operation source ≠ wallet refuse |
| `budget/{2.x,3.x}/` | Over Maximum Amounts refuse |

- Community node types (`@elitelephant/n8n-nodes-stellar.*`) for clone → community import.
- Secrets via `REPLACE_*` only.
- Full Testnet unsigned XDR kept where present.
- Pack commit `f2af9b59075769fac667b5c3f74c808d7903f51c`; tarball sha256 `95b29b4580485f427177358b3a0e60598dd9d02dff95eea04f4261a881852dc8`.
- Label **local-tip-verification** — not npm-registry PASS. No Mainnet.
- Later code changes are not in these runs; they are covered by the unit suite, the dist suite (tests on the compiled build) and runs in real n8n 2.50.9 and 3.5.5 (SQLite, one process, mock AI model, Testnet).

## Budget refuse run

- 2.x: **PASS** — `Operation 1 sends more than 'Maximum Amounts' allows`
- 3.x: **PASS** — `Operation 1 sends more than 'Maximum Amounts' allows`
