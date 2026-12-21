# Reference binaries

Copied from OffCKB 0.4.13 (`~/Library/Application Support/offckb-nodejs/devnet/specs/`),
the same files the devnet deploys as system scripts:

| File | Script | Source |
| --- | --- | --- |
| `sudt` (1,696 bytes) | Simple UDT, RFC 0025 | nervosnetwork/ckb-production-scripts, C |
| `xudt` (33,696 bytes) | Extensible UDT, RFC 0052 | nervosnetwork/ckb-production-scripts, C |

Used only by `tests/offline/simple-udt.test.ts`, to run the same transactions
on my own token (`rust/contracts/simple-udt`) and on the standard ones.
