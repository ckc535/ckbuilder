# CKBuilder Weekly Report: Week 4

| | |
| --- | --- |
| **Name** | Kraven |
| **Week ending** | 29 November 2026 |
| **Repo** | https://github.com/ckc535/ckbuilder |
| **Theme** | Digital Objects (Spore): one cell per object, content you pay for byte by byte, and four ways the script says no |

## 1. Where week 3 left off

Week 3 ended with data cells, an xUDT token and script groups. The plan for week 4 was the next Beginner exercise, **Create a DOB**.

A DOB looked like the natural next step. In week 3 a token was a data cell that a type script checks. A DOB is the same idea with different rules: the data is content (text, an image), and the rule is "this content never changes".

One week 3 follow-up first. While running the testnet steps, `pnpm xudt balance` crashed with `Cannot convert 0x to a BigInt`. I found two causes:
- **The indexer matches type args by prefix.** My balance query also returned cells of a *different* token, whose args are my owner hash plus 4 bytes of flags. I now compare the whole type script.
- **One cell has the xUDT type but empty data.** Decoding its amount threw. Cells with less than 16 bytes of data are now skipped.

## 2. Material studied

- [Create a DOB](https://docs.nervos.org/docs/dapp/create-dob): done on devnet, then on public testnet
- Spore protocol docs: what a Spore cell and a Cluster cell are, and how a DOB points to its cluster
- [spore-contract](https://github.com/sporeprotocol/spore-contract): `lib/errors/src/error.rs`, to put a name on each error code I hit
- Molecule encoding (table, `Bytes`, `BytesOpt`): just enough to read `SporeData` by hand
- [CCC docs](https://docs.ckbccc.com/) and the `@ckb-ccc/spore` source: `createSporeCluster`, `createSpore`, `transferSpore`, `meltSpore`, cobuild helpers

## 3. Concepts I can now explain

### 3.1 A DOB is one cell, and its id is born from an input

A DOB is a single cell whose type script is Spore. The type args (32 bytes) are the **spore id**:
the hash of the transaction's first input plus the output index, the same trick as Type ID.

That input is consumed by the mint, so nobody can produce the same id again. After a melt, the id is gone for good.

### 3.2 Where the content lives: SporeData, byte by byte

The cell data is a molecule table `SporeData { content_type, content, cluster_id }`. Here is a real one from devnet, the 9-byte `hello DOB`:

```
2b000000                      total_size = 43
10000000 1e000000 2b000000    offsets: 16, 30, 43  (3 fields)
0a000000 746578742f706c61696e content_type: length 10, "text/plain"
09000000 68656c6c6f20444f42   content: length 9, "hello DOB"
                              cluster_id: offset 43 = end of data, so 0 bytes = None
```

I wrote a parser for this by hand (`parseSporeData` in `lib/dob.ts`). An offline test checks that it agrees with the library codec.

With a cluster, `cluster_id` becomes 4 bytes of length plus the 32-byte id, which adds 36 bytes.

### 3.3 Capacity: the week 3 rule, with a bigger cell

A Spore cell occupies **126 bytes** before any data:

```
capacity 8 + lock 53 (secp256k1) + type 65 (32 code hash + 1 hash type + 32 spore id) = 126
```

So the minimum capacity is 126 + data bytes, and every byte of content is one more CKB. Measured on devnet:

| DOB | Data bytes | Capacity |
| --- | --- | --- |
| `hello DOB`, no cluster | 43 | 169 CKB |
| `seed #1`, in a cluster | 77 | 203 CKB |
| `melt me`, no cluster | 41 | 167 CKB |
| `w4-sprout.svg` (418 bytes), in a cluster | 491 | 617 CKB |
| Cluster "Kraven Garden" | 65 | 191 CKB |

The content type is paid for too: `image/svg+xml` costs 3 CKB more than `text/plain`.

### 3.4 A cluster is borrowed, not spent

To mint a DOB that names a cluster, the transaction must carry the cluster cell. In my mint, the cluster cell is:
- an **input**, so its owner's signature proves the right to mint into it;
- an **output**, recreated byte for byte with the same 191 CKB;
- a **cell dep**, which is how the Spore script reads it.

The SVG mint on devnet had 2 inputs (cluster + CKB), 3 outputs (cluster, DOB, change) and 4 cell deps.

### 3.5 Four ways the Spore script said no

I made the Spore script reject a transaction on purpose, in four different ways. Each case is a devnet test that checks both the error code and where it is reported:

| What I tried | Reported at | Code | Name in `error.rs` |
| --- | --- | --- | --- |
| A DOB naming a cluster, without bringing the cluster | `Outputs[..].Type` | 6 | `ClusterCellNotInDep` |
| Content type `"hello"` | `Outputs[0].Type` | 80 | `Illformed` |
| Content type `""` | `Outputs[0].Type` | 64 | `InvalidContentType` |
| A transfer that also changes the content | `Inputs[0].Type` | 61 | `ModifySporePermanentField` |

The last row is reported on the **input**. This is week 3's script-group rule again: the DOB being transferred already exists, so its group has an input and an output, and CKB names the first cell of the group.

Probing content types with `--dry` surprised me. `TEXT/PLAIN`, `text/plain;charset=utf-8` and `dob/1` are accepted, and `text/` is rejected. `image/png` with the content `"x"` is also accepted.
So Spore checks the **syntax** of the MIME type and nothing about the content itself. A wallet or explorer must not trust the content type blindly.

### 3.6 Transfer keeps everything except the lock; melt returns the deposit

- **Transfer.** The id, data and capacity stay the same. The lock changes, and the out point changes, because the old cell is consumed and a new one created (week 3, section 3.2).
- **Melt.** The DOB is spent and nothing with its type comes out. The holder melted the 203 CKB DOB and got back **202.99999355 CKB**, which is the capacity minus a 645-shannon fee.
  The CKB in a DOB is a deposit for storage, not a price.

### 3.7 Spore v2 wants a cobuild action

My first mint on devnet without cobuild data failed with error code 8, `InvliadCoBuildWitnessLayout` (the typo is in the source).
Spore v2 needs a cobuild message in the witnesses that describes the action (create, transfer, melt).
`pnpm inspect` on the SVG mint shows 3 witnesses: `#0` 85 bytes (the signature, as in week 3), `#1` 0 bytes and `#2` 575 bytes (the cobuild action).

## 4. What I built

```
lib/dob.ts                  Spore scripts per network, cluster / mint / transfer / melt,
                            capacity footprint, SporeData parser written by hand
scripts/dob.ts              pnpm dob cluster | mint | list | show | transfer | melt --network ... [--dry]
assets/w4-sprout.svg        the content of my DOB (418 bytes)
tests/offline/spore-data    byte layout and capacity, no node
tests/devnet/dob            cluster -> mint -> 4 rejections -> transfer -> melt
tests/testnet/dob           audit of my testnet mint
```

| Suite | Tests | What it proves |
| --- | --- | --- |
| `offline/spore-data` | 7 | 3 offsets, empty cluster_id costs 0 bytes and a cluster 36; my parser agrees with the codec; a wrong total_size is caught; 126-byte cell; 1 byte = 1 CKB; the content type is paid for |
| `devnet/dob` | 7 | The cluster is in inputs, outputs and cell deps; capacity is exactly the footprint; errors 6, 80, 64, 61 at the right place; transfer changes only the lock and out point; melt returns capacity minus fee |
| `testnet/dob` | 5 | Committed, 32-byte id, well-formed SporeData with a MIME type, capacity covers the footprint, cluster spent and recreated |

Test runs, compared to week 3:

```
pnpm test           5 suites, 32 tests passed   (was 4 suites, 25 tests)
pnpm test:devnet    6 suites, 28 tests passed   (was 5 suites, 21 tests)
pnpm test:testnet   5 suites, 19 tests passed   (was 4 suites, 14 tests)
```

Transactions:

| Chain | What | Hash | Block |
| --- | --- | --- | --- |
| testnet | Cluster "Kraven Garden" (id `0x5890a1a2942944551ba01528979f204c73bd8ee6d47494aa64838c1613fe18d0`) | `0x420ded399a6ca09b83b824857548c0e786d6240e073dca86bd2afa5ed3683fde` | 23,224,335 |
| testnet | DOB `w4-sprout.svg` in that cluster (id `0x40078dbed71242907dbc6299b2eec14ed74e2d7a205e46bc4bf88c697c51a1aa`) | `0x2cef271d0cfd07d78b0ab6542884feaec0382e532e5ff9e897cf3b0c3066b0d5` | 23,224,348 |

## 5. Problems I hit

**The latest `@ckb-ccc/spore` did not match my CCC.** The newest version depends on `@ckb-ccc/core` 1.24, and I am on 1.12.2.
I mapped each spore version to its core dependency and pinned **1.5.14**, the last version built against 1.12.2, instead of upgrading everything mid-week.

**On devnet, the library looked for the testnet Spore scripts.** The library chooses its scripts by address prefix, and my devnet client uses `ckt` like testnet.
I now pass the OffCKB devnet deployment (`spore`, `spore_cluster` from `system-scripts.json`) explicitly. On testnet I keep the library's defaults.

**Error code 8 on the first mint.** I first set `cobuild: false` for devnet, guessing the OffCKB build was older. It is Spore v2 as well, and it wants the cobuild action (section 3.7).

**Minting into a cluster on devnet failed to find the cluster.** The library's "clusterCell" mode looks the cluster up with the default (testnet) scripts again.
I now put the cluster in inputs, outputs and cell deps myself, add its cobuild action, and then let `createSpore` add the DOB. The same code runs on both networks.

**`--dry` failed with `-11` in the lock, not in Spore.** I dry-ran an unsigned transaction, so secp256k1 had no signature to check. The CLI now signs first.

**TypeScript could not see `@ckb-ccc/spore/advanced`.** The project uses `moduleResolution: "Node"`, which ignores package `exports`.
I added one `paths` entry in `tsconfig.json` and did not change the resolution mode, because the contracts build depends on it.

## 6. Environment

- macOS 27.0.1, Apple M1 Pro (arm64)
- Node v24.10.0, pnpm 10.11.0
- OffCKB 0.4.13 (devnet Spore: code hash `0x7e8bf78a…`, `data2`)
- @ckb-ccc/core 1.12.2, @ckb-ccc/spore 1.5.14, ckb-testtool 1.0.5, jest 29 + ts-jest, tsx 4.19.2

## 7. Next week

- **Build a Simple Lock**, the last Beginner exercise, together with Script course Class 1. Week 3's `size-cap` already showed the trap: a lock must check its whole group, not just the first input.
- Read the DOB Cookbook for `dob/0` and `dob/1`: content that is a "DNA" string, decoded through a pattern stored in the cluster description. This week I only used plain text and SVG.

## 8. Evidence

`pnpm test`, including the SporeData layout suite:

![offline tests](images/w4-01-offline-tests.png)

A cluster on devnet:

![cluster devnet](images/w4-02-cluster-devnet.png)

The SVG DOB minted into the cluster, with its data read byte by byte:

![mint svg devnet](images/w4-03-mint-svg-devnet.png)

Read back from the chain (`pnpm dob show`):

![show](images/w4-04-show.png)

Transfer (dry run) and melt:

![transfer and melt](images/w4-05-transfer-melt.png)

The DOB suite: life cycle plus four rejections:

![dob devnet](images/w4-06-dob-devnet.png)

`pnpm test:devnet` totals:

![devnet all](images/w4-07-devnet-all.png)

Cluster and DOB on testnet:

![cluster testnet](images/w4-08-cluster-testnet.png)

![mint testnet](images/w4-09-mint-testnet.png)

`pnpm test:testnet` with the DOB audit:

![testnet tests](images/w4-10-testnet-tests.png)

The mint transaction, field by field:

![inspect](images/w4-11-inspect.png)

On the explorer: [cluster tx](https://testnet.explorer.nervos.org/transaction/0x420ded399a6ca09b83b824857548c0e786d6240e073dca86bd2afa5ed3683fde) and [mint tx](https://testnet.explorer.nervos.org/transaction/0x2cef271d0cfd07d78b0ab6542884feaec0382e532e5ff9e897cf3b0c3066b0d5)

![explorer dob](images/w4-12-explorer-dob.png)

## 9. References

- Nervos docs, the Spore contract source and the CCC docs listed in section 2.
