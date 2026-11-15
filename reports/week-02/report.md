
# CKBuilder Weekly Report: Week 2

| | |
| --- | --- |
| **Name** | Kraven |
| **Week ending** | 15 November 2026 |
| **Repo** | https://github.com/ckc535/ckbuilder |
| **Theme** | Tests that can fail, and the Transfer CKB exercise on devnet + testnet |

## 1. Where week 1 left off

Week 1 ended with `hello-world` deployed on devnet and testnet, plus one test that sent a transaction calling it.
That test had no failure case, so a green run proved very little.

This week I had two goals:
- make every test prove something, including cases that must be rejected;
- do the first basic dApp exercise, Transfer CKB, and check its numbers against the chain instead of trusting the tutorial output.

## 2. Material studied

- [Transfer CKB](https://docs.nervos.org/docs/dapp/transfer-ckb), done on devnet, then on public testnet
- [Cell](https://docs.nervos.org/docs/tech-explanation/cell) and [Capacity](https://docs.nervos.org/docs/tech-explanation/capacity)
- [Script](https://docs.nervos.org/docs/tech-explanation/script): lock vs type, script groups
- [ckb-js-vm quick start](https://docs.nervos.org/docs/script/js/js-quick-start): the `args` layout
- [CCC docs](https://docs.ckbccc.com/): `Transaction`, `completeInputsByCapacity`, `completeFeeBy`
- [OffCKB Quick Start](https://docs.nervos.org/docs/getting-started/quick-start), re-read after having to reset the devnet

## 3. Concepts I can now explain

### 3.1 A capacity is both a balance and a byte budget

Every byte a cell occupies costs 1 CKB, including the 8-byte capacity field itself.
A plain secp256k1 cell takes:

| field | bytes |
| --- | --- |
| capacity | 8 |
| lock.code_hash | 32 |
| lock.hash_type | 1 |
| lock.args (blake160 of pubkey) | 20 |
| **total** | **61** |

So 61 CKB is the minimum for such a cell, and the node enforces it.
I asked the devnet node to verify both amounts with `sendTransactionDry`:

```
60 CKB -> REJECTED  InsufficientCellCapacity(Outputs[0]):
                    expected occupied capacity (0x16b969d00) <= capacity (0x165a0bc00)
61 CKB -> ACCEPTED
```

`0x16b969d00` = 6,100,000,000 shannons = 61 CKB, and `0x165a0bc00` = 60 CKB.

### 3.2 There is no balance to update, and no fee field

A transfer of 100 CKB:
- consumes whole cells as inputs;
- creates one output for the recipient;
- creates one *change* cell back to the sender.

The fee is never stated anywhere; it is just `sum(inputs) − sum(outputs)`. On devnet it came out at 464 shannons for a one-input, two-output transfer.

The change cell is an ordinary cell, so it also needs at least 61 CKB. To send 100 CKB, the sender therefore needs roughly 161 CKB plus the fee, unless the inputs happen to add up to exactly 100 CKB plus the fee.

My testnet transfer:

```
0x2e22607da17179db3071a74614a6aed82ef34715b046c30c7601e857f410a856
```

### 3.3 Lock scripts run on inputs, type scripts on inputs *and* outputs

The test that calls hello-world puts it in the **type** script of a new output.
Had it been a lock, it would not run until someone later spent that cell.
Both rejected devnet transactions reported `source: Outputs[0].Type`, which confirms that the script ran on the output.

This is why token standards such as sUDT/xUDT are type scripts.
A token has to check every cell being created, so that nobody can mint tokens out of nothing.
A lock only ever sees the cells being spent.

### 3.4 How ckb_js_vm finds the JavaScript

`ckb_js_vm.args` = 2 flag bytes | `code_hash` of the bytecode (32 bytes) | `hash_type` (1 byte).
With `hash_type = data2`, the code hash is the blake2b hash of the deployed cell's data.
The devnet and testnet tests check this directly: `hashCkb(cell.outputData) == codeHash` in `scripts.json`.

Getting the args wrong does not fail quietly:

| case | script return code |
| --- | --- |
| bytecode cell dep missing | 1 |
| code hash points at nothing | 1 |
| args truncated to 10 bytes | -12 |

### 3.5 Amount units in CCC

`ccc.fixedPointFrom(100)` is 100 CKB (10,000,000,000 shannons), but `ccc.fixedPointFrom(100n)` is 100 **shannons**: a bigint is treated as already scaled.
`lib/transfer.ts` passes amounts as strings so the unit is never ambiguous.

### 3.6 Deploying code costs capacity too

`dist/hello-world.bc` is 1305 bytes.
The code cell holding it on testnet has a capacity of exactly 1366 CKB: 1305 for the data, plus 61 for the cell itself.
That CKB stays locked for as long as the code stays on chain.
`tests/testnet/deploy.test.ts` checks this number against the live cell.

## 4. What I built

```
lib/network.ts       devnet client via OffCKB proxy :28114, testnet via testnet.ckb.dev
lib/transfer.ts      buildTransfer(), CKB/shannon helpers, 61-byte minimum cell
lib/ledger.ts        resolves inputs, prints in / out / fee
scripts/transfer.ts  CLI: pnpm transfer --network <devnet|testnet> [--to --amount] [--dry]
tests/offline/       no network
tests/devnet/        needs offckb node
tests/testnet/       read-only, public chain
```

| Suite | Tests | What it proves |
| --- | --- | --- |
| `offline/bytecode` | 5 | `dist/hello-world.bc` hashes to the codeHash recorded for devnet and testnet. Changing one byte changes the identity. The devnet deploy charged 1 CKB per byte. |
| `offline/hello-world` | 4 | Run in ckb-debugger: returns 0 and logs on the happy path. Non-zero return code when the bytecode cell dep is missing, the code hash is wrong, or the ckb_js_vm args are truncated. |
| `devnet/invoke` | 4 | The deployed code cell is live and hashes to the code hash. The node commits a call. The node rejects the call without the cell dep and with a wrong code hash. |
| `devnet/transfer` | 4 | Recipient + change outputs, fee = in − out, inputs dead afterwards, 60 CKB rejected / 61 CKB accepted. |
| `testnet/deploy` | 3 | My week 1 testnet deploy: committed at block 22,145,099, code cell live with my exact bytecode, capacity = 1305 + 61 CKB. |
| `testnet/transfer` | 4 | My testnet transfer: committed, two outputs, fee correct, inputs dead. |

Test runs, compared to week 1 (2 tests, one of which needed a node):

```
pnpm test           2 suites, 9 tests passed   (offline)
pnpm test:devnet    2 suites, 8 tests passed   (run twice in a row, both green)
pnpm test:testnet   ⟨2 suites, 7 tests passed⟩
```

Transactions:

| Chain | What | Hash | Block |
| --- | --- | --- | --- |
| testnet | hello-world deploy (week 1) | [`0x2e22607d…f410a856`](https://testnet.explorer.nervos.org/transaction/0x2e22607da17179db3071a74614a6aed82ef34715b046c30c7601e857f410a856) | 22,145,099 |
| testnet | Transfer 100 CKB + change | ⟨hash⟩ | ⟨block⟩ |
| devnet | Transfer 100 CKB (CLI) | ⟨hash⟩ | ⟨block⟩ |
| devnet | hello-world invocation | ⟨hash⟩ | ⟨block⟩ |

Only the testnet rows can be checked by someone else. The devnet runs on my machine.

## 5. Problems I hit

**The suite only passed when run one file at a time.**
Running all devnet tests together failed with `PoolRejectedRBF` and `PoolRejectedDuplicatedTransaction`.
The week 1 test sent its transaction without waiting for it to commit. That transaction sat in the mempool still holding its input cell, so the next test picked the same cell and the node treated the new transaction as an attempt to replace the old one.
Every test that sends a transaction now waits for `committed`. The checks that only need the node's verdict (60/61 CKB, missing cell dep, wrong code hash) use `sendTransactionDry`, which verifies without entering the mempool.

**`pnpm deploy` failed with `ChainSpec: file not found`.**
The devnet's config folder had been deleted while `offckb node` was still running. The running node kept answering RPC calls from its open files, which made the problem confusing, but anything that re-read the config failed.
Restarting `offckb node` created a fresh chain, so every old devnet hash became invalid and hello-world had to be redeployed. The testnet deploy was not affected.

**Noisy test output.** The WASM debugger triggers a Node `ExperimentalWarning`, and the template test printed a verification box for every script. Neither was an error, but it buried the real results. The warning is now disabled in the test scripts, and only the lines I want as evidence are logged.

## 6. Environment

- macOS 27.0.1, Apple M1 Pro (arm64)
- Node v24.10.0, pnpm 10.11.0
- OffCKB 0.4.13 (offline tests use the WASM ckb-debugger bundled with ckb-testtool)
- ckb-testtool 1.0.5, @ckb-ccc/core 1.12.2, jest 29 + ts-jest, tsx 4.19.2

## 7. Next week

- Store Data on Cell: write data into a cell, then read it back over raw RPC rather than trusting the tutorial output, and check that the capacity grows by 1 CKB per byte.
- RFC 0022 (transaction structure).
- Start using my own testnet key instead of the public OffCKB account.

## 8. Evidence

Devnet node running:

![devnet node](images/w2-01-devnet-node.png)

Tool versions and devnet tip through the proxy:

![toolchain](images/w2-02-toolchain.png)

hello-world redeployed on the fresh devnet:

![deploy devnet](images/w2-03-deploy-devnet.png)

`pnpm test`: offline suites, including the three failure cases and the script's own return codes:

![offline tests](images/w2-04-offline-tests.png)

`pnpm test:devnet`:

![devnet tests](images/w2-05-devnet-tests.png)

Transfer CLI on devnet: 60 rejected, 61 accepted, 100 sent:

![transfer devnet](images/w2-06-transfer-devnet.png)

Transfer on public testnet:

![transfer testnet](images/w2-07-transfer-testnet.png)

`pnpm test:testnet`: my week 1 deploy and this week's transfer, checked against the live chain:

![testnet tests](images/w2-08-testnet-tests.png)

The same transaction on the [explorer](https://testnet.explorer.nervos.org/transaction/⟨hash⟩):

![explorer](images/w2-09-explorer.png)

## 9. References

- Nervos docs pages listed in section 2.
- [karasbuilder/ckbuilder](https://github.com/karasbuilder/ckbuilder), another CKBuilder participant's public repo. I used their week 2 report as a reference for what to test (asserting on the script's return code, the 60/61 CKB check). The code and report here are my own.
