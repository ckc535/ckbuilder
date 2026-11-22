# CKBuilder Weekly Report: Week 3

| | |
| --- | --- |
| **Name** | Kraven |
| **Week ending** | 22 November 2026 |
| **Repo** | https://github.com/ckc535/ckbuilder |
| **Theme** | Data in cells, a token with an owner and a holder, and why a script must check its whole group |

## 1. Where week 2 left off

Week 2 was about moving CKB around: a transfer, the 61 CKB floor, and tests that can fail.
At the end of it, I said week 3 would cover three things:
- Store Data on Cell, read back over raw RPC instead of through the tutorial's UI;
- RFC 0022, the transaction structure;
- my own testnet key instead of the public OffCKB account.

All three are done. I also did the Fungible Token exercise, because a token cell is a data cell that a script checks, and that seemed like the natural next step from Store Data.

Then one sentence in RFC 0022 kept bothering me: a script runs once per *group*, not once per cell. I measured it, and then wrote a small type script that gets it wrong on purpose, to see what that mistake costs.

## 2. Material studied

- [Store Data on Cell](https://docs.nervos.org/docs/dapp/store-data-on-cell), done on devnet, then on public testnet
- [Create a Fungible Token](https://docs.nervos.org/docs/dapp/create-token), done on devnet with two accounts, then on testnet
- [RFC 0052: Extensible UDT](https://github.com/nervosnetwork/rfcs/blob/master/rfcs/0052-extensible-udt/0052-extensible-udt.md): owner mode, the amount layout
- [RFC 0022: Transaction Structure](https://github.com/nervosnetwork/rfcs/blob/master/rfcs/0022-transaction-structure/0022-transaction-structure.md): the six arrays, script groups, witnesses
- [Cell](https://docs.nervos.org/docs/tech-explanation/cell), re-read with data in mind
- [CCC docs](https://docs.ckbccc.com/): `completeInputsByUdt`, `getInputsUdtBalance`, `addCellDepsOfKnownScripts`

## 3. Concepts I can now explain

### 3.1 Data is not part of the cell struct, but you still pay for it

My first guess was that `CellOutput.occupiedSize` would grow with the data. It does not: it stays at 61 for a secp256k1 cell no matter what I store.
The data sits in a separate array, `outputs_data`, which is indexed in parallel with `outputs`.
The chain adds the two together when it checks capacity:

```
capacity 8 + lock 53            = 61  <- CellOutput.occupiedSize
+ data                          = N
minimum capacity                = 61 + N CKB
```

I stored a 43-byte string, so the cell needed exactly 104 CKB.
Instead of testing 1 CKB below that, I went down a single shannon:

```
104 CKB - 1 shannon -> REJECTED
  InsufficientCellCapacity(Outputs[0]):
  expected occupied capacity (0x26be36800) <= capacity (0x26be367ff)
```

`0x26be36800` is 10,400,000,000 shannons, which is 104 CKB. The rule is exact, with no rounding.

One related detail: the limit counts bytes, not characters. `"tuần"` is 4 characters but 6 bytes in UTF-8, so it locks 6 CKB.

### 3.2 A cell cannot be edited, only replaced

The tutorial only writes data. I also wanted to see what an "update" looks like, since there is no update operation.
`pnpm store-data --rewrite` consumes the old cell and creates a new one with the new data:

- the old out point is dead (`get_live_cell` no longer returns it as live);
- the new cell has a **new** out point (new tx hash). Anyone who stored a reference to the old one now holds a dead reference;
- going from 43 bytes to 17 bytes freed 26 CKB, which came back to me as change.

So the CKB locked for data works like a deposit, not a fee. I get it back when I shrink or remove the data.

### 3.3 xUDT: the owner names the token, the holder holds it

An xUDT cell has two scripts, which belong to two different people:

| | script | args | who |
| --- | --- | --- | --- |
| lock | secp256k1 | holder's pubkey hash | can spend this cell |
| type | xUDT | **owner's lock hash** | which token this is, and who may mint it |

The amount is the first 16 bytes of the cell data, as a little-endian u128.
That makes a token cell at least 8 + 53 + 65 + 16 = 142 CKB.

The rule (RFC 0052): if any input is locked by the owner's lock (its lock hash equals `type.args`), the transaction is in **owner mode** and may create tokens.
Otherwise, the total in the outputs must be no more than the total in the inputs.

I tested every side of that rule on devnet. Owner = OffCKB account #0, holder = account #1:

| case | who signs | result |
| --- | --- | --- |
| issue 500,000 to the holder | owner | committed |
| holder sends 120,000 to the owner | holder only | committed |
| holder outputs 1 more than inputs | holder only | rejected at `Inputs[0].Type`, error code -52 |
| holder outputs 1,000 less (burn) | holder only | **accepted** |
| holder "issues" the owner's token from nothing | holder only | rejected at `Outputs[0].Type` |

Two things surprised me here:
- **Burning needs no permission.** Destroying tokens is just "outputs < inputs", which the rule allows. Only creating tokens is restricted.
- **The failing script group is different in the last two rows.** When the holder mints extra, there are token cells among the inputs, so the xUDT group includes them and the error is reported against `Inputs[0]`. When the holder issues from nothing, no input carries the xUDT type, so the group only has outputs and the error is reported against `Outputs[0]`. It is the same script with the same rule, but the error points somewhere else depending on where the type appears.

### 3.4 The transaction, field by field

I wrote `pnpm inspect` to print a committed transaction in the order RFC 0022 uses.
Here is a devnet token transfer, where the owner sends 1 token to the holder:

```
cell_deps    2   (read, not consumed)
  code      0x1bb87da347…115b1bf7:6      <- xUDT
  depGroup  0x4d804f1495…ede76293:0      <- secp256k1
header_deps  0
inputs       3   (consumed)
  #0  142 CKB          lock owner  type xUDT
  #1  142 CKB          lock owner  type xUDT
  #2  41,995,763 CKB   lock owner
outputs      3   (created)
  #0  142 CKB          lock holder type xUDT  data 16 B
  #1  142 CKB          lock owner  type xUDT  data 16 B   <- token change
  #2  41,995,763 CKB   lock owner                         <- CKB change
witnesses    1
  #0  85 bytes
fee = inputs - outputs = 900 shannons
```

What I can now read from it:
- **cell_deps** are *read*, not consumed. The xUDT code cell is a dep of every xUDT transaction on the chain and stays live.
- **inputs** only point at previous outputs (tx hash + index). Their capacity and lock are not in the transaction; they are resolved from the chain. That is why my `ledgerOf()` has to look up every input.
- **witnesses**: 3 inputs, but only **one** witness. All three inputs share the owner's lock, so they form one group with one signature (85 bytes), placed at the position of the group's first input. This was the first hint of section 3.5.
- there is still no fee field.

### 3.5 Script groups, and the bug they invite

**Measured (devnet, dry-run cycles):** 1 to 5 inputs under one secp256k1 lock stayed at about 1.61–1.65M cycles. Adding a second lock (a second group) took it to about 3.30M. The lock runs once per group.
The 1–5 input numbers are not identical; they move by up to about 2% in both directions, because the cost of verifying a signature depends on the message being signed.

**What that means for a script:** I wrote the same rule twice as a ckb-js-vm type script. The rule is "a cell with this type holds at most CAP bytes (default 16)".
- `size-cap-naive` reads only `loadCellData(0, SOURCE_GROUP_OUTPUT)`;
- `size-cap` iterates the group with `QueryIter`.

| typed outputs (bytes) | naive | fixed |
| --- | --- | --- |
| [10] | accept | accept |
| [200, 10] | reject 10 | reject 10 |
| [10, 200] | **accept** | reject 11 |
| [10, 10, 10, 200] | **accept** | reject 13 |
| burn (typed input, no typed output) | **reject -7** | accept |

The naive version has two bugs:
- any cell after the first is never checked;
- when the group has no outputs it crashes reading output #0, so a cell carrying this type can never be destroyed.

The fixed version returns 10 + the index of the offending cell, which makes failures easy to read.
Both scripts cost around 13.3M cycles. Most of that is starting the JS VM, about 8 times the cost of the native secp256k1 lock. For a rule this small, a script in Rust or C would be far cheaper. I want to measure that in a later week.

Measured cycles, from my run:

```
1 input(s), 1 lock group  -> 1635989 cycles
2 input(s), 1 lock group  -> 1651641 cycles
3 input(s), 1 lock group  -> 1609983 cycles
4 input(s), 1 lock group  -> 1616315 cycles
5 input(s), 1 lock group  -> 1632994 cycles
1 group -> 1635989 cycles, 2 groups -> 3302332 cycles
```

### 3.6 Tokens are balanced one by one

Each xUDT token is a different type script (different args), so each one is its own group with its own sum.
In one transaction, the holder:
- burned 5 of token A and created 5 of token C, owned by account #2: **rejected** at `Outputs[1].Type`;
- burned 5 of token A and minted 5 of token B, which the holder owns: **accepted**.

The total number of "tokens" is the same in both. What matters is that group C has outputs and no inputs, and is not in owner mode.

## 4. What I built

```
lib/cell-data.ts            minCapacity(), write and rewrite a data cell
lib/xudt.ts                 tokenType(), issue, send/burn, u128 encode/decode
lib/raw-rpc.ts              plain JSON-RPC get_live_cell, no SDK
scripts/store-data.ts       pnpm store-data --network ... --text | --read | --rewrite [--short --dry]
scripts/xudt.ts             pnpm xudt info | issue | send | balance --network ...
scripts/inspect-tx.ts       pnpm inspect --network ... <tx hash>
tests/offline/units         byte arithmetic, no node
tests/devnet/store-data     write, raw read-back, 1 shannon short, rewrite
tests/devnet/xudt           owner vs holder: issue, transfer, mint, burn, stranger, per-token sums
tests/devnet/script-groups  cycles for 1..5 inputs in one group, and for two groups
contracts/size-cap-naive    type script that only checks output #0 of its group (wrong on purpose)
contracts/size-cap          the same rule, checking every cell of the group
tests/offline/size-cap      both versions on the same 7 transactions, in ckb-debugger
tests/testnet/store-data    audit of my testnet write
tests/testnet/xudt          audit of my testnet issuance
```

| Suite | Tests | What it proves |
| --- | --- | --- |
| `offline/units` | 8 | `occupiedSize` ignores data; minimum = 61 + bytes; UTF-8 counts bytes; u128 encoding, including overflow; token cell = 142 CKB |
| `devnet/store-data` | 4 | Capacity exactly 61 + N. Raw `get_live_cell` returns the same string and data hash. 1 shannon short is rejected. A rewrite kills the old cell and returns the freed CKB. |
| `offline/size-cap` | 8 | The naive script lets a second oversized cell through and crashes on a burn; the fixed one rejects with the index of the bad cell |
| `devnet/xudt` | 7 | Owner issues to the holder. The holder transfers without the owner. Mint rejected, burn accepted, stranger issue rejected, one token's surplus cannot pay for another |
| `devnet/script-groups` | 2 | 1 to 5 inputs under one lock: about the same cycles. Two locks: about double |
| `testnet/store-data` | 3 | Committed, capacity = 61 + data, raw RPC returns the same bytes |
| `testnet/xudt` | 4 | Committed, u128 amount, owner mode (an input's lock hash = type args), no token inputs |

Test runs, compared to week 2:

```
pnpm test           4 suites, 25 tests passed   (was 2 suites,  9 tests)
pnpm test:devnet    5 suites, 21 tests passed   (was 2 suites,  8 tests)
pnpm test:testnet   4 suites, 14 tests passed   (was 2 suites,  7 tests)
```

Transactions:

| Chain | What | Hash | Block |
| --- | --- | --- | --- |
| testnet | ⟨N⟩ bytes stored, ⟨61+N⟩ CKB locked | ⟨hash⟩ | ⟨block⟩ |
| testnet | 1,000,000 xUDT issued | ⟨hash⟩ | ⟨block⟩ |

Only the testnet rows can be checked by someone else. The devnet suites create new transactions every time they run.

Both testnet transactions are signed with my own testnet key, funded from the faucet. They no longer use the OffCKB public account.

## 5. Problems I hit

**`completeFeeBy` crashed on devnet with `Cannot destructure property 'mean' of null`.**
When no fee rate is given, CCC asks the node for `get_fee_rate_statistics`. A quiet local devnet has no statistics, so the call returns null.
Week 2's transfer code passed 1000 explicitly, which is why it never hit this. The rate is now a shared `FEE_RATE` constant.

**My first script-group test failed, twice, with different numbers.** I asserted that 1, 2 and 3 inputs under one lock cost *exactly* the same cycles. The first run gave 1,639,393 / 1,650,980 / 1,651,061. The second run went *down* with more inputs. Signature verification cost depends on the message, and each transaction has a different hash, so the numbers move by a couple of percent. The test now checks "within 5% for one group, at least 1.8× for two groups", which is the claim I actually care about.

**`ScriptNotFound` while collecting "plain" cells.** I picked cells with empty data to spend in the cycle test. Some of them still carried the hello-world type script from week 2, and spending them made the node look for that script's code, which wasn't in the cell deps. A plain cell now means no type *and* no data.

**A token cell is more than 61 CKB.** My first estimate of the CKB needed for the testnet issuance was too low. The type script adds 65 bytes and the amount adds 16 (section 3.3).

## 6. Environment

- macOS 27.0.1, Apple M1 Pro (arm64)
- Node v24.10.0, pnpm 10.11.0
- OffCKB 0.4.13
- ckb-testtool 1.0.5, @ckb-ccc/core 1.12.2, jest 29 + ts-jest, tsx 4.19.2

## 7. Next week

- Create DOB (Spore), the fourth Beginner exercise.
- Then Build a Simple Lock. `size-cap` already taught me the main trap: a lock must check every input of its group, not just the first.
- Read RFC 0052 again for the extension mechanism, which I skipped (`flags` in the args).

## 8. Evidence

Devnet node:

![devnet node](images/w3-01-devnet-node.png)

`pnpm test`, including the new byte-arithmetic suite:

![offline tests](images/w3-02-offline-tests.png)

Store data on devnet through the CLI: write, raw read-back, 1 shannon short, rewrite:

![store data cli](images/w3-03-store-data-cli.png)

The store-data suite:

![store data devnet](images/w3-04-store-data-devnet.png)

xUDT on devnet: owner, holder, mint rejected, burn accepted, stranger rejected, per-token sums:

![xudt devnet](images/w3-05-xudt-devnet.png)

Script groups, measured in cycles:

![script groups](images/w3-06-script-groups.png)

`size-cap-naive` against `size-cap` on the same transactions:

![size-cap naive vs fixed](images/w3-06b-size-cap.png)

`pnpm test:devnet` totals:

![devnet all](images/w3-07-devnet-all.png)

Store data on testnet:

![store data testnet](images/w3-08-store-data-testnet.png)

xUDT issued on testnet:

![xudt testnet](images/w3-09-xudt-testnet.png)

`pnpm test:testnet`, both new transactions audited against the live chain:

![testnet tests](images/w3-10-testnet-tests.png)

A transaction, field by field (`pnpm inspect`):

![inspect](images/w3-11-inspect.png)

On the explorer: [store data](https://testnet.explorer.nervos.org/transaction/0x36c33a6f5a91672a37d88202506881d6d35157645e99aa8a2bc495f5b4e0922a) and [xUDT](https://testnet.explorer.nervos.org/transaction/0x358a5e10585f7cb75c8fd119814627d1c30cd22f1e8287ae6747aa9670f66d6a):

![explorer store data](images/w3-12-explorer-store-data.png)

![explorer xudt](images/w3-13-explorer-xudt.png)

## 9. References

- Nervos docs and RFCs listed in section 2.
