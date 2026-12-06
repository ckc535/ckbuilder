# CKBuilder Weekly Report: Week 5

| | |
| --- | --- |
| **Name** | Kraven |
| **Week ending** | 06 December 2026 |
| **Repo** | https://github.com/ckc535/ckbuilder |
| **Theme** | My first lock script: a hash-lock that works, costs 1.1 KB, and is unsafe the moment it is used |

## 1. Where week 4 left off

Week 4 was the DOB exercise. At the end of it I said week 5 would be **Build a Simple Lock**, the last Beginner exercise.

Until now every script I wrote was a type script that checks outputs: `size-cap` in week 3, and the Spore rules I tested in week 4. A lock is the other half. It runs when a cell is **spent**, and it decides who may spend it.

I picked a hash-lock, because it is the simplest lock I could think of that is not "always success": the cell opens for whoever shows a secret whose blake2b equals the hash in the args. There is no key and no signature.

## 2. Material studied

- [Build a Simple Lock](https://docs.nervos.org/docs/dapp/simple-lock): the hash-lock idea and the witness layout
- Script course, Class 1 (Validation Model): when a lock runs, and on which cells
- [RFC 0022](https://github.com/nervosnetwork/rfcs/blob/master/rfcs/0022-transaction-structure/0022-transaction-structure.md) again: how a witness belongs to an input, and `WitnessArgs`
- `@ckb-js-std/bindings` type definitions: `loadScript`, `loadWitness`, `SOURCE_GROUP_INPUT`, `Blake2b`
- `offckb deploy --help`: deploying a single file

## 3. Concepts I can now explain

### 3.1 The lock script, byte by byte

My lock is not a new script type. It is the ckb_js_vm script with my bytecode and my hash in its args:

```
code_hash  = ckb_js_vm
args (67)  = 0000                 2 flag bytes
             1cb78bc6…41afae      hash-lock bytecode hash (data2 = blake2b of the code)
             04                   hash type data2
             b93a008b…54acdb      blake2b("Kraven tuan 5"): the 32 bytes my code checks
```

A cell with this lock occupies 8 + 32 + 1 + 67 = **108 bytes**, so it needs at least 108 CKB, not the usual 61.

The lock also has an address (`ckt1qzky…`). Anyone can send CKB to it from any wallet without knowing the secret, because the address only contains the hash.

### 3.2 Which witness does a lock read?

The lock reads `loadWitness(0, SOURCE_GROUP_INPUT)`: the witness at the same position as the **first input of its group**. I tested this in ckb-debugger:

| Case | Result |
| --- | --- |
| Right secret | 0 |
| Wrong secret (`open sesam`) | 12 |
| No witness | 11 |
| `WitnessArgs` with an empty lock field | 11 |
| Args too short | 10 |
| 3 inputs with the same lock, 1 witness | 0, one group, the lock runs once |
| My cell is input #1, secret in witness #1 | 0 |
| My cell is input #1, secret in witness #0 | 11: the secret is there, but at the wrong position |
| 2 different secrets, 2 witnesses | 0, 0: two locks, two groups |

On devnet I opened two 200 CKB cells with one witness. The owner got 399.99999604 CKB, so the fee was 396 shannons.

The plan for this week asked: *"if a lock only checks the first cell, what goes wrong?"* For a hash-lock, nothing does. Every cell in the group has the same args, so one secret is meant to open all of them.
The "first cell only" trap from week 3 (`size-cap-naive`) is about type scripts and **outputs**, where every cell carries different data. The real problem with my lock is somewhere else (section 3.4).

### 3.3 No signature, so the fee comes out of the unlocked cell

The unlock transaction has no input from my wallet, so there is nothing to sign. Its only output is the unlocked capacity minus the fee (`tx.estimateFee`). The secret is the whole proof, which is why `pnpm hash-lock unlock` needs no private key.

### 3.4 The moment you use the secret, it is public

The secret travels in witness #0 of the unlock transaction, and witnesses are on chain forever. Two tests show what follows:

- **Reuse.** On devnet I locked a 300 CKB cell under the same hash, opened a different cell, and then played a stranger (account #1).
  The stranger read the secret back from my unlock tx (`secretFromTx`), and took the 300 CKB: they got 299.99999648 CKB.
- **No binding to the transaction.** Offline, the same witness opens the cell with 1, 3 or 7 outputs of any kind. The lock never looks at outputs and signs nothing.
  So even on first use, anyone who sees my tx in the mempool can copy the secret, build their own tx paying themselves with a higher fee, and race me.

This is the clearest answer I have so far to why secp256k1 signs the **transaction hash**: the proof is tied to one exact transaction. A real hash-lock (as in an HTLC) is always combined with a signature or with a condition on the outputs.

### 3.5 Smaller script, cheaper deploy, fewer cycles

My first version imported `@ckb-js-std/core` for `HighLevel.loadWitnessArgs` and `hashCkb`, and its bytecode was **29,423 bytes**. On chain, 1 byte of code costs 1 CKB to deploy.

Blake2b is native in ckb-js-vm (`bindings.Blake2b`), so I rewrote the lock with `bindings` only, reading the two molecule tables (Script and WitnessArgs) by hand, as I did for SporeData in week 4.

| | Bytecode | Cycles per run |
| --- | --- | --- |
| Week 3 `size-cap` (`@ckb-js-std/core`) | 29,293 bytes | ~13.3M |
| `hash-lock` (`bindings` only) | **1,111 bytes** | ~3.97M |

## 4. What I built

```
contracts/hash-lock         lock script: blake2b(WitnessArgs.lock) == args[35..67], bindings only
lib/hash-lock.ts            lock script / cell deps per network, lock, unlock (no signer),
                            read a secret back out of a tx
scripts/hash-lock.ts        pnpm hash-lock info | lock | list | unlock | peek --network ... [--dry]
scripts/deploy-one.js       pnpm deploy:one <contract> [--network]: deploy one .bc, merge the record
tests/offline/hash-lock     9 witness/group cases + size + "outputs are not bound", in ckb-debugger
tests/devnet/hash-lock      108 CKB minimum, lock, 12, 11, open 2 cells with 1 witness, stranger reuse
tests/testnet/hash-lock     audit of my testnet lock and unlock
```

| Suite | Tests | What it proves |
| --- | --- | --- |
| `offline/hash-lock` | 11 | Bytecode < 4 KB; right/wrong/missing/empty witness; bad args; one group = one run; the witness position follows the input; two secrets = two groups; any outputs are accepted |
| `devnet/hash-lock` | 6 | A cell is 108 bytes; 3 cells locked; wrong secret rejected with 12 at `Inputs[0].Lock`; no witness rejected with 11; 2 cells opened with 1 witness and no signature; a stranger reuses the secret from chain |
| `testnet/hash-lock` | 4 | Both txs committed; the lock is ckb_js_vm + my code hash + 32-byte hash; the unlock spends that cell and its witness hashes to the args; one witness, no signature |

Test runs, compared to week 4:

```
pnpm test           6 suites, 43 tests passed   (was 5 suites, 32 tests)
pnpm test:devnet    7 suites, 34 tests passed   (was 6 suites, 28 tests)
pnpm test:testnet   6 suites, ⟨23⟩ tests passed  (was 5 suites, 19 tests)
```

Transactions:

| Chain | What | Hash | Block |
| --- | --- | --- | --- |
| testnet | Deploy hash-lock (1,111 bytes) | ⟨hash⟩ | ⟨block⟩ |
| testnet | Lock ⟨200⟩ CKB under blake2b(secret) | ⟨hash⟩ | ⟨block⟩ |
| testnet | Unlock with the secret, no signature | ⟨hash⟩ | ⟨block⟩ |

## 5. Problems I hit

**29 KB of bytecode for 60 lines of logic.** See section 3.5. I only noticed when I looked at `dist/` before deploying and compared it with week 1's `hello-world.bc`, which is 1.3 KB.

**`offckb deploy` erased my week 2 record.** I deployed only `dist/hash-lock.bc` to devnet, and `deployment/scripts.json` came back with `hash-lock.bc` as the *only* devnet entry, so the `hello-world.bc` record was gone.
I had made a copy beforehand and merged it back. `pnpm deploy:one` now does that merge every time. On testnet it passes the key through a temporary file, not on the command line.

**`-11` again, this time in my own test.** I sent the lock transaction with `client.sendTransaction`, the way I send unlocks. A lock tx spends my secp256k1 cells, so it must be signed. It was the same error code as week 4's unsigned dry run.

**Devnet suites must not run in parallel.** Running two devnet test files in one `jest` call without `--runInBand` made `invoke.test.ts` fail: both files spent cells of the same wallet at the same time. `pnpm test:devnet` already runs them one by one.

## 6. Environment

- macOS 27.0.1, Apple M1 Pro (arm64)
- Node v24.10.0, pnpm 10.11.0
- OffCKB 0.4.13, ckb-js-vm (system script on devnet, public deployment on testnet)
- @ckb-js-std/bindings 1.0, @ckb-ccc/core 1.12.2, ckb-testtool 1.0.5, jest 29 + ts-jest, tsx 4.19.2

## 7. Next week

- Script course **Class 2: Script Basics**, and start Rust: ownership, structs, enums.
- Rewrite `hash-lock` in Rust, and compare bytecode size and cycles with the 1,111 bytes / 3.97M of the JS version.
- Fix the flaw from section 3.4 in the Rust version: the witness carries the secret **and** a signature, so the unlock is tied to one transaction.

## 8. Evidence

`pnpm test`, with the hash-lock table:

![offline tests](images/w5-01-offline-tests.png)

Bytecode sizes:

![bytecode size](images/w5-02-bytecode-size.png)

Deploying only hash-lock, without losing the other records:

![deploy devnet](images/w5-03-deploy-devnet.png)

Locking on devnet (hash, args, address, 108 CKB minimum):

![lock devnet](images/w5-04-lock-devnet.png)

Wrong secret, dry run, unlock:

![unlock devnet](images/w5-05-unlock-devnet.png)

A stranger reads the secret from the chain and uses it:

![steal devnet](images/w5-06-steal-devnet.png)

The devnet suite, and all devnet suites:

![hash-lock devnet](images/w5-07-hash-lock-devnet.png)

![devnet all](images/w5-08-devnet-all.png)

Testnet: deploy, lock, unlock:

![deploy testnet](images/w5-09-deploy-testnet.png)

![lock testnet](images/w5-10-lock-testnet.png)

![unlock testnet](images/w5-11-unlock-testnet.png)

`pnpm test:testnet` with the hash-lock audit:

![testnet tests](images/w5-12-testnet-tests.png)

On the explorer: [unlock tx](https://testnet.explorer.nervos.org/transaction/⟨hash⟩). The witness is the secret, readable by anyone:

![explorer unlock](images/w5-13-explorer-unlock.png)

## 9. References

- Nervos docs, the Script course and RFC 0022 listed in section 2.
