# Signer refuse evidence (pre-release local tip 0.0.5)

Sanitized local tip Signer refuse executions for reimport.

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
- Tip pack SHA `f2af9b59075769fac667b5c3f74c808d7903f51c`; tarball sha256 `95b29b4580485f427177358b3a0e60598dd9d02dff95eea04f4261a881852dc8`.
- Label **local-tip-verification** — not npm-registry PASS. No Mainnet.
- Evidence frozen at pack SHA above (docs may advance HEAD without re-packing).

## Budget refuse run

- 2.x: **PASS** — `Operation 1 sends more than 'Maximum Amounts' allows`
- 3.x: **PASS** — `Operation 1 sends more than 'Maximum Amounts' allows`
