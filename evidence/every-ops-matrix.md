# Every-ops matrix — 0.0.5 build candidates (commits a5b21b2 and f2af9b5)

- **Label:** local-tip-verification (NOT npm-registry PASS)
- **Package:** `@elitelephant/n8n-nodes-stellar@0.0.5`, build candidates packed from commits `a5b21b2` and `f2af9b5` (2026-12-12; the last column says which), not of any published release
- **Pack commit of the last re-pack:** `f2af9b59075769fac667b5c3f74c808d7903f51c`
- **Tarball sha256:** `95b29b4580485f427177358b3a0e60598dd9d02dff95eea04f4261a881852dc8`
- **Later changes:** commits after `f2af9b5` changed `nodes/`, `credentials/` and `transport/`; those changes are not in these runs. They are checked by the unit suite and the dist suite (the same tests run on the compiled build), and partly exercised in real n8n 2.50.9 and 3.5.5 (SQLite, one process, Testnet; only the operations that `EVIDENCE.md` and CHANGELOG list for each run). The AI Agent with a real model ran later, on 2026-12-23, on the published 0.0.9 from npm; see the Release 0.0.9 section of `EVIDENCE.md`. The public-network (Mainnet) payment was made later, on 2026-12-23, with the published 0.0.8; see the Mainnet test payment section of `EVIDENCE.md`.
- **Install:** `local-tip-tarball-custom-extensions` (local tip pack; not community-packages registry)
- **Public key:** `GDSOUQFN6KUYDNHAKDMJEXDC5IZV6P56JG4ZGFNIU7KIAA7BPOQ4OTZS`
- **Date:** 2026-12-12

Portable public proof: pack commit + tarball sha256 + explorer hashes below (and `EVIDENCE.md`).

| op | channel | result | hash-or-readonly | tip sha |
|---|---|---|---|---|
| get-account | 2.x | PASS | read-only | `a5b21b25a67cb6601a8876f0fe3ef3e37b552b3c` |
| get-account | 3.x | PASS | read-only | `a5b21b25a67cb6601a8876f0fe3ef3e37b552b3c` |
| get-payments | 2.x | PASS | read-only | `a5b21b25a67cb6601a8876f0fe3ef3e37b552b3c` |
| get-payments | 3.x | PASS | read-only | `a5b21b25a67cb6601a8876f0fe3ef3e37b552b3c` |
| build-payment | 2.x | PASS | unsigned Build hash `f7d143cb745119fa8b4d9a6fb25060581399ea35fd9821f008d37336222f47f8` (not submitted) | `a5b21b25a67cb6601a8876f0fe3ef3e37b552b3c` |
| build-payment | 3.x | PASS | unsigned Build hash `d7a6becec32bc8b4058a4aaeadf78294aead7a6de492b81083878ac59c735a45` (not submitted) | `a5b21b25a67cb6601a8876f0fe3ef3e37b552b3c` |
| check-paid | 2.x | PASS | `ebf70c9fa2d9abe06e3df5b8780a651b748d5959c7bd2f62ec3fe535e12dd078` | `a5b21b25a67cb6601a8876f0fe3ef3e37b552b3c` |
| check-paid | 3.x | PASS | `090d4a26b6f760277b0c7f1363a443e34f13918e7e5425b651d8545095726008` | `a5b21b25a67cb6601a8876f0fe3ef3e37b552b3c` |
| get-transaction | 2.x | PASS | `ebf70c9fa2d9abe06e3df5b8780a651b748d5959c7bd2f62ec3fe535e12dd078` | `a5b21b25a67cb6601a8876f0fe3ef3e37b552b3c` |
| get-transaction | 3.x | PASS | `090d4a26b6f760277b0c7f1363a443e34f13918e7e5425b651d8545095726008` | `a5b21b25a67cb6601a8876f0fe3ef3e37b552b3c` |
| get-fee-stats | 2.x | PASS | read-only | `a5b21b25a67cb6601a8876f0fe3ef3e37b552b3c` |
| get-fee-stats | 3.x | PASS | read-only | `a5b21b25a67cb6601a8876f0fe3ef3e37b552b3c` |
| sign-submit-within-policy | 2.x | PASS | `ebf70c9fa2d9abe06e3df5b8780a651b748d5959c7bd2f62ec3fe535e12dd078` | `a5b21b25a67cb6601a8876f0fe3ef3e37b552b3c` |
| sign-submit-within-policy | 3.x | PASS | `090d4a26b6f760277b0c7f1363a443e34f13918e7e5425b651d8545095726008` | `a5b21b25a67cb6601a8876f0fe3ef3e37b552b3c` |
| submit-only | 2.x | PASS | `57e3403d4e6eaeaa468b736d356f25d82f394405b62c699875391f2075590a01` | `a5b21b25a67cb6601a8876f0fe3ef3e37b552b3c` |
| submit-only | 3.x | PASS | `649acb774c47669db8cfdacad13518fefdc7e31c09dfdba7e4a820bf9958cf41` | `a5b21b25a67cb6601a8876f0fe3ef3e37b552b3c` |
| sign-no-submit | 2.x | PASS | signed hash `49aea60aa95cfe943d872b5a5240f1d7478e823ef9cb92f330303ce742f68995` (not submitted) | `a5b21b25a67cb6601a8876f0fe3ef3e37b552b3c` |
| sign-no-submit | 3.x | PASS | signed hash `6a0a1de5bd5ec074b57080559a8584f7aca0710f33faf9cc23545247beab650e` (not submitted) | `a5b21b25a67cb6601a8876f0fe3ef3e37b552b3c` |
| signer-refuse-incomplete-policy | 2.x | PASS | refuse-why (incomplete policy) | `a5b21b25a67cb6601a8876f0fe3ef3e37b552b3c` |
| signer-refuse-incomplete-policy | 3.x | PASS | refuse-why (incomplete policy) | `a5b21b25a67cb6601a8876f0fe3ef3e37b552b3c` |
| signer-refuse-sep29 | 2.x | PASS | refuse-why (SEP-29 memo_required) | `f2af9b59075769fac667b5c3f74c808d7903f51c` |
| signer-refuse-sep29 | 3.x | PASS | refuse-why (SEP-29 memo_required) | `f2af9b59075769fac667b5c3f74c808d7903f51c` |
| signer-refuse-path | 2.x | PASS | refuse-why (StrictSend cross-asset) | `f2af9b59075769fac667b5c3f74c808d7903f51c` |
| signer-refuse-path | 3.x | PASS | refuse-why (StrictSend cross-asset) | `f2af9b59075769fac667b5c3f74c808d7903f51c` |
| signer-refuse-source | 2.x | PASS | refuse-why (source mismatch) | `f2af9b59075769fac667b5c3f74c808d7903f51c` |
| signer-refuse-source | 3.x | PASS | refuse-why (source mismatch) | `f2af9b59075769fac667b5c3f74c808d7903f51c` |
| signer-refuse-budget | 2.x | PASS | refuse-why (over Maximum Amounts) | `f2af9b59075769fac667b5c3f74c808d7903f51c` |
| signer-refuse-budget | 3.x | PASS | refuse-why (over Maximum Amounts) | `f2af9b59075769fac667b5c3f74c808d7903f51c` |
| trigger-poll | 2.x | PASS | `f00525b6e83f65746c205a1148235e51da28605f51fa7dea66fa8499640702af` | `a5b21b25a67cb6601a8876f0fe3ef3e37b552b3c` |
| trigger-poll | 3.x | PASS | `7f8b18950856db077455e7e311dbb507bc90afd6a9becad2635acbad0b1b2e36` | `a5b21b25a67cb6601a8876f0fe3ef3e37b552b3c` |
| agent-path (OpenRouter real) | 2.x | PASS | `75f5f8ba268c90b5ced3f16d65499b0a7a28a8620b4a89ca5540eb49a9f475d0` | `f2af9b59075769fac667b5c3f74c808d7903f51c` |
| agent-path (OpenRouter real) | 3.x | PASS | `5c49927029557e42652fb3063c8eb7462fc9acd1f0a9de193219bd4e47e2d4eb` | `f2af9b59075769fac667b5c3f74c808d7903f51c` |

## Honesty

- Do **not** treat this file as registry Agent verification for published npm.
- Agent run of the f2af9b5 build candidate: **PASS** both channels with real OpenRouter model `openai/gpt-4o-mini`. Its workflow and execution files were in `evidence/agent/{2.x,3.x}/` until 2026-12-23, when the runs of the published 0.0.9 replaced them; they stay in the repository's git history. The stub-model Agent rows of release 0.0.4 are in `EVIDENCE.md`.
- Mainnet: not part of these runs (2026-12-12). The Mainnet test payment of 2026-12-23 is in the Mainnet test payment section of `EVIDENCE.md`.
- Optional refuses (SEP-29 / path / source / budget) **PASS** on the 0.0.5 build candidates (2.x + 3.x). Portable executions: `evidence/signer-refuse/`.
- **sign-no-submit** **PASS** both channels (Sign within policy, submit off). The hash is the signed envelope's hash; the transaction was not submitted, so Horizon answers 404 for it.
- Matrix tip pack SHA tracks the refuse-pack / Agent exercise (`f2af9b5…`); earlier every-ops rows still cite `a5b21b2…`. Docs note at Agent verification record: `ade58c0…`.

## Optional refuse fixtures (2026-12-12)

- memo_required destination G: `GAI2TCYOKXFVHLSQZLCMPENLNJSU4OZC6RBMNDPIO5KPVFGF53JQSKCT` (Friendbot + ManageData on Testnet; manageData hash `ef4ac4dc93690c2ea909560e888a03c52fc5f8d818244ba09c39dbf6aaad5c9c`; Horizon `data_attr['config.memo_required']` = `MQ==`)
- path issuer G (fixture only): `GBXX7OKXW3WXZ7LM3KNKSVWLHW5D2NQFR66345IWUAFHAXYDEDECWRPB`
- foreign op.source G (fixture only): `GBXZ2THQNBBB5AIU6RMGPCODI55F7RLY3JMRTTV6IGGTAPCYWDEX6F53`
- Tip pack SHA for refuse rows: `f2af9b59075769fac667b5c3f74c808d7903f51c` / tarball sha256 `95b29b4580485f427177358b3a0e60598dd9d02dff95eea04f4261a881852dc8`
- Earlier every-ops rows keep tip SHA `a5b21b25a67cb6601a8876f0fe3ef3e37b552b3c` from the prior local tip pack exercise.
