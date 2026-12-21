# CKBuilder Weekly Report: Week 7

| | |
| --- | --- |
| **Name** | Kraven |
| **Week ending** | 20 December 2026 |
| **Repo** | https://github.com/ckc535/ckbuilder |
| **Theme** | My own token in 2.8 KB of Rust: it agrees with sUDT and xUDT on every case, and one missing overflow check would mint 2^128 tokens |

## 1. Where week 6 left off

In week 6 I rewrote my week 5 hash-lock in Rust. For week 7 I planned to:
- write my own token type script, with the rule "sum of outputs ≤ sum of inputs, unless the owner is present", in Rust;
- run the week 3 owner/holder cases on it, and compare with the standard xUDT.

All of this is done. In addition, I ran every case on **sUDT** too, so each transaction ran on three token scripts.

Still open from week 5: tying the hash-lock unlock to one transaction (secret + signature). I said I would do it if the UDT work left time. It did not, so it moves to week 8 (section 7).

## 2. Material studied

- Script course, **Class 3: UDT**
- [RFC 0025: Simple UDT](https://github.com/nervosnetwork/rfcs/blob/master/rfcs/0025-simple-udt/0025-simple-udt.md), and the sUDT tutorial
- [RFC 0052: Extensible UDT](https://github.com/nervosnetwork/rfcs/blob/master/rfcs/0052-extensible-udt/0052-extensible-udt.md): flags, extension scripts, owner mode
- `ckb-std` 1.1: `syscalls::load_cell_data` with a short buffer, `load_cell_by_field(CellField::LockHash)`, `Source::GroupInput` / `GroupOutput`

## 3. Concepts I can now explain

### 3.1 A token is a whole type script, not just its args

My token, `simple-udt`, keeps exactly the cell layout of xUDT without extensions:

```
type  = { code_hash: blake2b(my binary), hash_type: data2, args: owner lock hash (32 bytes) }
data  = amount, u128 little-endian, first 16 bytes
```

A token cell is 8 + lock 53 + type 65 + data 16 = **142 CKB**, the same as an xUDT cell. Because the layout is the same, the week 3 helpers (`lib/xudt.ts`, `pnpm xudt`) work unchanged with `--impl mine`.

`pnpm xudt info` and `pnpm xudt info --impl mine` print the **same args**, because the owner is the same. They are still **two different tokens**: the code hash is different, so the type script is different, so it is a different script group. Each script adds up only its own cells.

### 3.2 The rule, and why it only looks at inputs

```
owner mode: some INPUT has a lock whose hash == args  -> accept (mint, burn, move)
otherwise:  sum(this group's outputs) <= sum(this group's inputs)
```

Exit codes: 0 ok, 20 args not 32 bytes, 21 a token cell with < 16 bytes of data, 22 u128 overflow, 23 outputs > inputs without the owner.

Owner mode checks **inputs** only. A cell can only be an input if its lock runs and agrees, which means the owner signed. Anyone can create an *output* with any lock. If outputs counted, anyone could mint just by sending 1 token to the owner. Case 8 below tests exactly this.

### 3.3 Three token scripts, one transaction

`tests/offline/simple-udt.test.ts` builds each transaction once and runs it in ckb-debugger three times. Only the type script's code changes: my Rust binary, sUDT (C, 1,696 bytes) and xUDT (C, 33,696 bytes), both copied from OffCKB.

| Case | mine | sUDT | xUDT |
| --- | --- | --- | --- |
| 1 owner issues 500,000 to holder | 0 | 0 | 0 |
| 2 holder sends 120,000 to owner | 0 | 0 | 0 |
| 3 holder mints 1 extra | **23** | -52 | -52 |
| 4 holder burns 1,000 | 0 | 0 | 0 |
| 5 stranger issues A from nothing | 23 | -52 | -52 |
| 6 burn 5 A, create 5 C (not mine) | A 0, C 23 | A 0, C -52 | A 0, C -52 |
| 7 burn 5 A, mint 5 B (mine) | 0, 0 | 0, 0 | 0, 0 |
| 8 owner lock only in an output | 23 | -52 | -52 |
| 9 burn everything | 0 | 0 | 0 |
| 10 output data 15 bytes | 21 | -2 | -2 |
| 11 data = amount + 4 extra bytes | 0 | 0 | 0 |
| 12 inputs sum overflows | 22 | -51 | -51 |
| 12b outputs sum overflows | 22 | -51 | -51 |
| 13 owner mode, output data 3 bytes | 0 | 0 | 0 |
| 13b holder spends that 3-byte cell | 21 | -2 | -2 |
| 14 args 20 bytes | 20 | -1 | -1 |

Cases 1–5 are the owner/holder cases of week 3, and 6–7 are week 3's "conservation is per token". On **all 16**, the three scripts accept and reject the same transactions. Only the error numbers differ, and the codes map one to one: 23↔-52, 21↔-2, 22↔-51, 20↔-1.

Two cases surprised me:
- **13 / 13b.** Owner mode skips every check, including the data format, in all three scripts. So the owner can create a token cell with 3 bytes of data. It is not a money problem (the owner can mint anyway), but that cell is **stuck**: any later spend without the owner fails with 21 / -2.
- **6.** The rejection is reported at `Outputs[1].Type`, not `Inputs[0]`: token C has no input, so its group starts at an output.

### 3.4 The overflow that mints 2^128 tokens

My `sum()` uses `checked_add`. To see why it matters, I replaced it with `wrapping_add` and reran the table:

| Case | `checked_add` | `wrapping_add` |
| --- | --- | --- |
| 12 inputs MAX + 1, output 1 | 22 | 23 (inputs wrap to 0, still rejected) |
| 12b input 1, outputs MAX + 2 | 22 | **0: accepted** |

In 12b, the outputs sum wraps around to 1, which is ≤ 1, so the rule passes. A holder with **1** token gets a cell with `u128::MAX` (about 3.4 × 10^38) tokens, without the owner.
The dangerous overflow is on the **output** side, because it makes the total look smaller. This is why RFC 0025 asks for overflow checks, and sUDT has its own error for it (-51).

### 3.5 Size and cycles

| | mine (Rust) | sUDT (C) | xUDT (C) |
| --- | --- | --- | --- |
| Binary | 2,864 bytes | 1,696 bytes | 33,696 bytes |
| Cycles, case 2 (transfer) | 6,395 | 6,090 | 17,538 |
| Cycles, case 14 (fails on the first check) | 1,768 | 1,714 | 9,974 |

- Mine is close to sUDT: about 5% more cycles, and 1.2 KB more code from the Rust runtime.
- xUDT costs about 3 times more. Even case 14, which stops at reading the args, costs xUDT almost 10K cycles. That is a fixed cost paid before any checking, like ckb-js-vm in week 6 but much smaller.
- On a real chain, this hardly matters. A whole transfer on devnet costs about **1.65M** cycles with either token, because almost all of it is the holder's secp256k1 lock. The type script adds 10–30K.

Unlike hash-lock, this script has no blake2b, so it needs no heap and no molecule crate. That is why it is 2.8 KB, not 10 KB.

## 4. What I built

```
rust/contracts/simple-udt           my token type script: owner mode, checked u128 sums, codes 20–23
tests/fixtures/sudt, xudt           the standard binaries, copied from OffCKB, for offline comparison
lib/simple-udt.ts                   type script + cell deps of my token per network
lib/xudt.ts                         buildIssue / buildTokenSend take an optional token (default xUDT)
scripts/xudt.ts                     pnpm xudt info | issue | send | balance --impl mine
tests/offline/simple-udt.test.ts    16 cases x 3 scripts (mine, sUDT, xUDT), codes + cycles, sizes
tests/devnet/simple-udt.test.ts     the 7 week 3 cases on xUDT and on mine, with node cycles
tests/testnet/simple-udt.test.ts    audit: issue tx typed by my binary in owner mode; send keeps the total
```

| Suite | Tests | What it proves |
| --- | --- | --- |
| `offline/simple-udt` | 17 | Mine < xUDT in size; mine, sUDT and xUDT agree on all 16 cases |
| `devnet/simple-udt` | 14 | For both xUDT and mine: issue committed; holder transfer committed; holder mint, stranger issue and "create C" rejected (23 / -52); burn and "mint own B" accepted |
| `testnet/simple-udt` | 3 | The issue tx is committed; its token output is typed by my binary, and its args is the lock hash of an input; the send keeps the total (21,000,000 in, 21,000,000 out) |

Test runs, compared to week 6:

```
pnpm test           8 suites, 73 tests passed   (was 7 suites, 56 tests)
pnpm test:devnet    9 suites, 57 tests passed   (was 8 suites, 43 tests)
pnpm test:testnet   7 suites, 26 tests passed   (was 6 suites, 23 tests)
```

Transactions:

| Chain | What | Hash | Block |
| --- | --- | --- | --- |
| testnet | Deploy simple-udt (2,864 bytes, cell 2,925 CKB) | `0x0a8a22145475f4edd8038e151c4e11ea88013080ce1ca2ed71530abd93924cd3` | 23,461,852 |
| testnet | Issue 21,000,000 tokens (owner mode, cell 142 CKB) | `0x72d6c0eba8e1042348c171817a92197f1ef94c65b948be4c16b01d80b3225f7b` | 23,461,858 |
| testnet | Send 1,000 tokens to another address, 20,999,000 back as change | `0x19ac0c282ff99d59b62aab7e41bec05b26fde61b6709c8aaddfbe7ec56693593` | 23,461,873 |

The code hash is `0x9734c2c7…3e6bc7` on both devnet and testnet: the same binary, so the same `data2` hash. The token id (args) is `0x7de82d61…bf250653`, the same as my week 3 xUDT token, because the owner is the same. It is still a different token.

## 5. Problems I hit

**My testnet send did not test the rule.** I sent the tokens from the owner's own wallet, so the owner's cells were inputs and the transaction ran in **owner mode**: the script accepted it without adding anything up. The audit now prints `owner mode: yes` for that tx.
The sum rule is only really exercised when a holder sends, which I tested on devnet (cases 2, 3, 4) and offline, but not on testnet yet.

**I can only compare against the standard binaries offline.** On devnet, sUDT and xUDT are deployed with hash type `type`, so their code hash does not tell me which file is running. For the offline comparison I used the files OffCKB ships (`tests/fixtures/`), which are the files the devnet deploys.

**ckb-debugger hung once.** During an offline run, one `ckb-debugger` process waited forever on its input, and jest stood still. Killing it and rerunning worked; it has not happened again.

## 6. Environment

- macOS 27.0.1, Apple M1 Pro (arm64)
- Node v24.10.0, pnpm 10.11.0, OffCKB 0.4.13, ckb-debugger 1.1.1
- Rust 1.95.0 (pinned), target `riscv64imac-unknown-none-elf`, ckb-std 1.1.0
- @ckb-ccc/core 1.12.2, ckb-testtool 1.0.5, jest 29 + ts-jest

## 7. Next week

- Script course **Class 5: Debugging** (ckb-debugger, mock transactions) and **Class 6: Type ID**.
- Deploy `simple-udt` with Type ID, upgrade the code, and check that cells with hash type `type` follow the upgrade while `data2` cells stay on the old code.
- Still open from week 5: the hash-lock unlock tied to one transaction (secret + signature).
- On testnet: a send from a holder (not the owner), so the sum rule runs on chain.

## 8. Evidence

Building, and the size of my token next to sUDT and xUDT:

![build](images/w7-01-build.png)

The offline table: 16 cases on mine, sUDT and xUDT:

![compare offline](images/w7-02-compare-offline.png)

Deploying simple-udt to devnet:

![deploy devnet](images/w7-03-deploy-devnet.png)

`pnpm xudt` with `--impl mine` on devnet: info, issue, send, balance:

![cli devnet](images/w7-04-cli-devnet.png)

The week 3 cases on xUDT and on my token, on devnet:

![compare devnet](images/w7-05-compare-devnet.png)

All devnet suites:

![devnet all](images/w7-06-devnet-all.png)

Testnet: deploy, issue, send:

![deploy testnet](images/w7-07-deploy-testnet.png)

![issue testnet](images/w7-08-issue-testnet.png)

![send testnet](images/w7-09-send-testnet.png)

`pnpm test:testnet` with the simple-udt audit:

![testnet tests](images/w7-10-testnet-tests.png)

## 9. References

- Script course, Class 3; RFC 0025 and RFC 0052, listed in section 2
- [ckb-production-scripts](https://github.com/nervosnetwork/ckb-production-scripts): the sUDT and xUDT C sources
- [ckb-std](https://github.com/nervosnetwork/ckb-std)
