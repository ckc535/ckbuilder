# CKBuilder Weekly Report: Week 8

| | |
| --- | --- |
| **Name** | Kraven |
| **Week ending** | 27 December 2026 |
| **Repo** | https://github.com/ckc535/ckbuilder |
| **Theme** | Type ID: I deployed my token with a bug on purpose, then fixed it for every holder without changing their cells, and saw what a `data2` token and ckb-debugger do in the same situation |

## 1. Where week 7 left off

In week 7 I wrote my own token type script, `simple-udt`, and deployed it with hash type `data2`. For week 8 I planned to:
- study Script course **Class 5 (Debugging)** and **Class 6 (Type ID)**;
- deploy `simple-udt` with Type ID, upgrade the code, and check that cells with hash type `type` follow the upgrade while `data2` cells stay on the old code;
- on testnet, a send from a holder (not the owner);
- the hash-lock unlock tied to one transaction (secret + signature), open since week 5.

The first two are done, on devnet and on testnet. The last two are **not** done (section 7).

## 2. Material studied

- Script course, **Class 5: Debugging** (ckb-debugger, mock transactions) and **Class 6: Type ID**
- [RFC 0022: Transaction Structure](https://github.com/nervosnetwork/rfcs/blob/master/rfcs/0022-transaction-structure/0022-transaction-structure.md): Type ID and hash types
- `ckb-debugger --help`, `offckb debug --help`
- How CCC stores cell deps of scripts deployed with Type ID (`cellDeps[].type` in `@ckb-ccc/core`)

## 3. Concepts I can now explain

### 3.1 Type ID: a code_hash that survives a new binary

With `data2`, a script's `code_hash` is the hash of the binary itself. A new binary means a new `code_hash`, so every cell that uses the old one keeps running the old code.

With Type ID, the code cell gets a **type script**:

```
code cell type = { code_hash: 0x…545950455f4944 ("TYPE_ID"), hash_type: type,
                   args: hashTypeId(first input of the deploy tx, output index) }
token type     = { code_hash: hash of that type script, hash_type: type, args: owner lock hash }
```

The token points at "whatever cell has this type script", not at the bytes. To upgrade, I spend the code cell and create a new one with the **same type script** and new data. The token's `code_hash` does not move.

The rules are built into the node:
- **create**: no input with this Type ID, one output, and args must equal the hash of this tx's first input. That input is spent once and never again, so nobody can make the same id again, me included.
- **upgrade**: one input, one output. The data may change.
- **delete**: one input, no output. This is allowed.
- Never more than one cell with the id on either side.

Type ID does not check **who** upgrades. That is the job of the code cell's **lock**.

### 3.2 A v1 with a bug, so the upgrade can be seen

To see which code runs, I needed two versions that behave differently. I reused the week 7 overflow experiment: a cargo feature `wrapping-sum` builds `simple-udt` with `wrapping_add` instead of `checked_add`.

| | File | Size | Data hash |
| --- | --- | --- | --- |
| v1 (bug) | `dist/simple-udt-v1-rs` | 2,856 bytes | `0xaa5a5aa8…1fae59b9` |
| v2 (fixed) | `dist/simple-udt-rs` | 2,864 bytes | `0x9734c2c7…3e6bc7` |

v2 is byte for byte the binary I deployed in week 7. I ran the 16 week 7 cases on both, and only two differ:

| Case | v1 | v2 |
| --- | --- | --- |
| 12 inputs sum overflows | 23 (inputs wrap to 0, still rejected) | 22 |
| 12b input 1, outputs MAX + 2 | **0: accepted** | 22 |

In 12b, a holder with 1 token creates `u128::MAX` tokens without the owner. That is the bug the upgrade has to fix.

### 3.3 The upgrade on devnet: same transaction, before and after

`tests/devnet/type-id.test.ts` deploys v1 with Type ID, and the owner issues two tokens to the holder:
- **T**: hash type `type`, through the Type ID;
- **D**: the same rules pinned with `data2` to the v1 bytes (its cell dep is a plain copy of v1).

Then the holder tries the 12b attack, the owner upgrades to v2, and the holder tries again. Every "attack" is a dry run, so nothing bad is committed.

| Step | Result |
| --- | --- |
| 1 deploy v1 with Type ID | committed, block 39,582 |
| 2 another cell with the same Type ID, without spending the code cell | **rejected**, `Outputs[0].Type` code **-3** |
| 5 attack on T (runs v1) | accepted, 1,616,644 cycles |
| 5 attack on D (runs v1) | accepted, 1,654,021 cycles |
| 6 holder signs an upgrade | **rejected**, `Inputs[0].Lock` code -2 |
| 7 upgrade into **two** cells with the id | **rejected**, `Inputs[0].Type` code **-2** |
| 8 owner upgrades to v2 | committed, block 39,594 |
| 9 attack on T with the **old** cell dep | rejected: `Resolve failed Unknown(OutPoint(…))` |
| 10 attack on T (now runs v2) | **rejected**, `Inputs[0].Type` code **22** |
| 11 attack on D | **still accepted**: `data2` still runs v1 |
| 12 holder sends 10 T | accepted: the holder's old T cells work under v2 |
| 13 owner deletes the code cell | accepted (dry run only) |

What I take from it:
- Steps 5 → 10: the same attack on the same token is accepted, then rejected, and the holder's cells never changed. The fix reached every holder at once.
- Step 11: `data2` matches by **bytes**. D runs v1 for as long as any cell holds those bytes, and **anyone** can deploy them again.
- Step 9: the `code_hash` stays, but the cell dep (out point) changes with every upgrade. A wallet has to look up the current code cell by its type script. CCC does this for xUDT on testnet: it stores both an out point and the Type ID script.
- The two `-2` are not the same error. In step 7 it is Type ID's "too many cells". In step 6 it is secp256k1's: the owner's input has no signature. An error code only means something next to the script that returned it.

### 3.4 type or data2: who do holders have to trust?

Step 13 is the other side of step 10. Whoever can spend the code cell can **change the rules of every token** that uses it, or **delete** the code. After a delete, every T cell is frozen forever, because the Type ID can never be created again.

The standard xUDT shows both choices:

| | code_hash | hash type |
| --- | --- | --- |
| testnet xUDT | `0x25c29dc3…0975bb` = hash of a Type ID script | `type`: upgradable by whoever holds its code cell's lock |
| mainnet xUDT | `0x50bd8d66…78a1b95` = hash of the binary | `data1`: can never change |

So `type` is useful while bugs are still being fixed, as it was for my v1. For a token people hold value in, `data` (or a Type ID whose lock nobody can open any more) means holders do not have to trust the deployer.

### 3.5 Debugging: mock transactions, `--bin`, and a trace build

**Mock transactions.** `pnpm type-id mock` writes the 12b attack as a ckb-debugger file: the tx, plus every cell it reads. The input is made up (nobody has to own tokens), but the cell dep is the **real code cell**, read from the chain when I run the command. ckb-debugger then runs only the token's type group, with no node:

| Run on the same file | Result |
| --- | --- |
| before the upgrade (code cell holds v1) | `Run result: 0`, 5,810 cycles |
| after the upgrade (code cell holds v2) | `Run result: 22`, 5,318 cycles |
| after, with `--bin dist/simple-udt-v1-rs` | `Run result: 0`: the old code, replayed without deploying it |

I did this on devnet and on testnet, with the same results.

**A trace build.** `ckb_std::debug!` only prints in debug builds and needs a heap, and my token has neither. I added a third build (`--features trace`) that uses ckb-std's allocator and prints through the debug syscall:

```
Script log: GroupInput[0] amount 1
Script log: GroupOutput[0] amount 340282366920938463463374607431768211455
Script log: GroupOutput[1] amount 2
Script log: GroupOutput: sum overflows u128 at cell 1
Run result: 22
```

It costs a lot: 14,712 bytes instead of 2,864, and 26,142 cycles instead of 5,318 on the same tx, mostly for formatting u128 numbers. The data hash of v1 and v2 did not change when I added the trace code, because it is compiled out of normal builds.

**ckb-debugger cannot run Type ID.** `offckb debug --tx-hash <upgrade tx>` runs both locks, then **panics** (`entered unreachable code`) on `Output[0].Type`. Type ID is built into the node in Rust, not a RISC-V binary in a cell, so the debugger has nothing to run. To check Type ID rules, I have to use the node (dry runs, as in 3.3).

## 4. What I built

```
rust/contracts/simple-udt           features: wrapping-sum (the v1 bug), trace (debug syscall logs)
scripts/build-rust.js               also builds dist/simple-udt-v1-rs and dist/simple-udt-trace-rs
lib/type-id.ts                      deploy / upgrade / delete with Type ID (CCC), tokens by type or data2,
                                    mock transactions for ckb-debugger
scripts/type-id.ts                  pnpm type-id deploy | upgrade | show | mock, records in deployment/type-id.json
scripts/keygen.ts                   pnpm keygen [--faucet]: a new testnet key of my own
tests/setup-verifier.ts             ckb-testtool passes the tx to ckb-debugger in a file, with a timeout (section 5)
tests/offline/simple-udt.test.ts    + v1 vs v2 on the 16 week 7 cases
tests/devnet/type-id.test.ts        the 13 steps of 3.3
tests/testnet/type-id.test.ts       audit of the deploy and upgrade txs
```

| Suite | Tests | What it proves |
| --- | --- | --- |
| `offline/simple-udt` (week 8 part) | 17 | v1 and v2 differ only in cases 12 and 12b |
| `devnet/type-id` | 13 | Section 3.3 |
| `testnet/type-id` | 4 | Both txs committed; deploy args = hash(first input, 0) and data = v1; the upgrade spends the deploy cell and keeps the type and lock, data = v2; the live code cell now is the upgrade's output |

Test runs, compared to week 7:

```
pnpm test           8 suites, 90 tests passed                (was 8 suites, 73 tests)
pnpm test:devnet    10 suites, 70 tests passed               (was 9 suites, 57 tests)
pnpm test:testnet   8 suites, 29 passed, 1 skipped           (was 7 suites, 26 tests)
```

The skipped test is the week 7 send audit: `TESTNET_SIMPLE_UDT_SEND_TX` is not set in my `.env`.

Testnet transactions (made on 29 December, with my new key):

| What | Hash | Block |
| --- | --- | --- |
| Deploy v1 with Type ID (2,856 bytes, cell 2,982 CKB) | `0xe623d237b758eef69c47e65f611f2281ecce99cbc25df388d223259d4145febd` | 23,542,472 |
| Upgrade to v2 (2,864 bytes, cell 2,990 CKB) | `0x15fa392e078b5a4b016a13efc1a6b61059fa32a6b85717f2df378ad4033e04cb` | 23,542,485 |

- Type ID (args): `0x2c26b7af…754ac6b`. The `code_hash` for users is `0x3231026a…be82691a`, the same before and after the upgrade.
- The upgrade spent the 2,982 CKB v1 cell and created a 2,990 CKB v2 cell. Apart from the 8 CKB for the 8 extra bytes, it cost a fee of 0.00003457 CKB.
- The code cell is locked by my own key (lock args `0x8bbbb605…`). Section 5 explains why I changed keys.

## 5. Problems I hit

**My testnet key was public.** The key I had used on testnet since week 1 was OffCKB's account #0, which is printed in OffCKB's docs. This week a testnet audit failed: my week 3 data cell ("I am Iron Man") had been spent on 23 December by tx `0xe50e7c57…`, which sent the CKB back to that same address. I cannot tell who sent it. With Type ID it matters much more: whoever holds the code cell's key can change my token's rules. I made a new key (`pnpm keygen`), funded it with 100,000 testnet CKB, and did this week's testnet work with it.

That audit also had a bug: for a spent cell, `get_live_cell` returns `unknown`, not `dead`. I fixed the test.

**`pnpm test` hung for 51 minutes.** This is the hang from week 7 again. ckb-testtool gives each tx to ckb-debugger over stdin (`spawnSync` with `input`). In one run that pipe was never closed. ckb-debugger was stuck in `read()` at 0% CPU (I checked its stack with `sample`), and jest waited for it with no timeout. I fixed it in `tests/setup-verifier.ts`, which replaces ckb-testtool's `verifyScript`: the tx now goes into a temp file and each run has a 60-second timeout. I ran the offline suite three times in a row after that, 11–13 seconds each.

**ckb-debugger and Type ID** (section 3.5): I expected `offckb debug` to work on any tx, but it panics on the Type ID group. Now I know it can only run scripts that are RISC-V code in a cell.

**My testnet work ran two days late.** The devnet work is from 26–28 December, but the testnet deploy and upgrade are from 29 December, after this week's report day.

## 6. Environment

- macOS 27.0.1, Apple M1 Pro (arm64)
- Node v24.10.0, pnpm 10.11.0, OffCKB 0.4.13, ckb-debugger 1.1.1
- Rust 1.95.0 (pinned), target `riscv64imac-unknown-none-elf`, ckb-std 1.1.0
- @ckb-ccc/core 1.12.2, ckb-testtool 1.0.5, jest 29 + ts-jest

## 7. Next week

- **Nervos DAO** (plan for week 9): RFC 0023, deposit on testnet, follow it across epochs, phase 1 withdraw. Then compute the expected interest from the AR field in the header and compare it with the real number.
- Still open: a token send from a **holder** on testnet, so the sum rule runs on chain. My new key makes this easier: the old key can be the holder.
- Still open since week 5: the hash-lock unlock tied to one transaction (secret + signature). I have moved it three times, so I will either do it next week or drop it from the plan.

## 8. Evidence

Building v1, v2 and the trace build:

![build](images/w8-01-build.png)

v1 vs v2 on the 16 week 7 cases: only 12 and 12b differ:

![v1 vs v2](images/w8-02-v1-vs-v2-offline.png)

The whole offline suite:

![offline all](images/w8-02.1-v1-vs-v2-offline.png)

Deploying v1 with Type ID on devnet:

![deploy devnet](images/w8-03-deploy-devnet.png)

ckb-debugger on the attack, before the upgrade (v1 accepts):

![debugger before](images/w8-04-debugger-before.png)

The upgrade to v2 on devnet:

![upgrade devnet](images/w8-05-upgrade-devnet.png)

The same attack after the upgrade: v2 rejects with 22, `--bin` v1 accepts, and the trace build shows where the sum overflows:

![debugger after](images/w8-06-debugger-after.png)

`offckb debug` on the upgrade tx: the locks run, then ckb-debugger panics on the Type ID group:

![offckb debug](images/w8-07-offckb-debug.png)

The 13 steps of the devnet Type ID test:

![devnet type id](images/w8-08-devnet-typeid.png)

Testnet: deploy v1 with Type ID:

![deploy testnet](images/w8-10-deploy-testnet.png)

Testnet: the debugger before and after the upgrade, and `show`:

![debugger testnet](images/w8-11-debugger-testnet.png)

`pnpm test:testnet`:

![testnet tests](images/w8-12-testnet-tests.png)

## 9. References

- Script course, Classes 5 and 6; RFC 0022, listed in section 2
- [ckb-standalone-debugger](https://github.com/nervosnetwork/ckb-standalone-debugger)
- [CKB Type ID system script](https://github.com/nervosnetwork/ckb/blob/develop/script/src/type_id.rs)
- [ckb-std](https://github.com/nervosnetwork/ckb-std)
