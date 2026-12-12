# CKBuilder Weekly Report: Week 6

| | |
| --- | --- |
| **Name** | Kraven |
| **Week ending** | 13 December 2026 |
| **Repo** | https://github.com/ckc535/ckbuilder |
| **Theme** | The same lock in Rust: 310 times fewer cycles, and 10 KB of code that I have to pay for myself |

## 1. Where week 5 left off

In week 5 I wrote `hash-lock` in JavaScript on ckb-js-vm. The bytecode was 1,111 bytes, and every run cost about 3.97M cycles.
I planned to start Rust this week, rewrite the lock in Rust, and compare the two on the same transaction.

I also wrote that the Rust version would fix the week 5 flaw (the secret becomes public once it is used) by adding a signature. **I did not do that this week.** Getting a Rust script to build and to match the JS version exactly took the whole week. The fix moves to section 7.

## 2. Material studied

- Script course, **Class 2: Script Basics**
- The Rust book, chapters 4–6: ownership and borrowing, slices, structs, enums, `match`, `Option`
- [Rust quick start](https://docs.nervos.org/docs/script/rust/rust-quick-start), and `nervosnetwork/ckb-script-templates` for the build flags
- `ckb-std` 1.1 docs: `entry!`, `syscalls::load_script` / `load_witness`, `high_level`, `SysError::LengthNotEnough`
- Molecule readers in `ckb-types` (`ScriptReader`, `WitnessArgsReader`)

## 3. Concepts I can now explain

### 3.1 In Rust, the binary IS the lock

In week 5 the lock's `code_hash` pointed to **ckb_js_vm**, and my code and my hash were packed into the args. In Rust the compiled RISC-V file is the script itself:

```
JS    code_hash = ckb_js_vm             args (67) = 0000 | bytecode hash | 04 | blake2b(secret)
Rust  code_hash = blake2b(binary file)  args (32) = blake2b(secret)
      hash_type = data2
```

What this changes:

| | JS | Rust |
| --- | --- | --- |
| Lock args | 67 bytes | 32 bytes |
| Minimum cell | 108 CKB | **73 CKB** (8 + 32 + 1 + 32) |
| Cell deps to unlock | 2 (ckb_js_vm + bytecode) | 1 |

With the same secret, the JS lock, the Rust lock and the lean Rust lock are three different scripts, so three different addresses. `pnpm hash-lock list` without `--impl rust` finds nothing.

### 3.2 A script has no OS: `no_std`, `no_main`, syscalls

A CKB script is built for `riscv64imac-unknown-none-elf`, which has no operating system, so there is no `std`. Removing `#![no_std]` fails with `can't find crate for std`.
The entry point comes from `ckb_std::entry!`. The only way the script can see the transaction is through syscalls: `load_script`, `load_witness(…, Source::GroupInput)`. The script group rules I tested in week 5 are the same, because they are rules of the VM, not of the language.

### 3.3 Two Rust versions

| | `hash-lock` | `hash-lock-lean` |
| --- | --- | --- |
| Reading data | syscall into a `Vec`, parsed with molecule `ScriptReader` / `WitnessArgsReader` | syscall into stack arrays, molecule offsets read by hand (as in the JS version) |
| Heap | ckb-std buddy allocator | none: a `#[global_allocator]` that always returns null |
| The secret | loaded whole | fed to blake2b 256 bytes at a time, using `load_witness` with an offset |
| Size | 21,752 bytes | **10,560 bytes** |

Both return the same exit codes as the JS version: 0 opens, 10 bad args, 11 no witness, 12 wrong secret.

The borrowing rules from chapter 4 showed up directly: a molecule *Reader* only borrows a `&[u8]` from the buffer I own, so nothing is copied.

### 3.4 The comparison

Same transactions, run in ckb-debugger (`tests/offline/hash-lock-rs.test.ts`):

| Case | Exit code (js / rust / lean) | JS cycles | Rust cycles | Lean cycles |
| --- | --- | --- | --- | --- |
| Right secret | 0 / 0 / 0 | 3,971,977 | 21,892 | 12,880 |
| Wrong secret | 12 / 12 / 12 | 3,876,173 | 21,432 | 12,420 |
| No witness | 11 / 11 / 11 | 3,768,461 | 14,362 | 4,460 |
| Args too short | 10 / 10 / 10 | 3,734,445 | 12,535 | 3,699 |
| 257-byte secret | 0 / 0 / 0 | 3,981,377 | 30,058 | 19,968 |
| 1 KB secret | 0 / 0 / 0 | 4,003,831 | 46,371 | 36,863 |

All 12 cases give the same exit code in all three versions.

On real chains (cycles reported by the node):

| | JS | Rust | Lean |
| --- | --- | --- | --- |
| devnet unlock | 3,981,000 | 21,894 | 12,823 |
| testnet unlock | 3,971,416 (week 5 tx) | not deployed | **12,872** |
| testnet unlock fee | 338 shannons | | 299 shannons |

What I read from it:

- **The JS cost is almost all start-up.** With no witness at all, the JS lock already uses 3.77M cycles, before my own code does anything. That is ckb-js-vm (410 KB) loading itself and starting QuickJS. The lean version fails the same case in 4,460 cycles.
- **Hashing costs about the same in both.** From an 11-byte to a 1 KB secret, JS goes up 32K cycles and lean goes up 24K. Blake2b in ckb-js-vm is native C code, not JavaScript.
- **Small bytecode ≠ cheap to run.** The JS file is 1,111 bytes, but it uses a 410 KB VM that someone else deployed. My Rust binary is 10–20 times bigger, and I pay for every byte myself: the lean deploy on testnet locked 10,621 CKB.
- **The fee does not depend on cycles.** The fee is paid per byte of the transaction. The Rust unlock is cheaper only because the transaction is smaller (32-byte args, 1 cell dep).

### 3.5 Where 21 KB goes

From `llvm-nm --size-sort` on an unstripped build: `blake2b_compress` is about 5 KB (12 unrolled rounds), the buddy allocator about 2.5 KB, `__ckb_std_main` about 1.7 KB, and molecule `Reader::from_slice` about 1 KB.
The lean version drops the allocator and molecule. Blake2b is still about half of what is left. Making it smaller would mean a rolled-loop blake2b: fewer bytes, more cycles.

## 4. What I built

```
rust/                               Cargo workspace, Rust 1.95.0 pinned in rust-toolchain.toml
  contracts/hash-lock               lock in Rust: ckb-std + molecule readers + heap
  contracts/hash-lock-lean          same lock: no heap, no molecule, secret hashed in chunks
  .cargo/config.toml                RISC-V flags from ckb-script-templates (+zba,+zbb,+zbc,+zbs,-a)
scripts/build-rust.js               pnpm build:rust: cargo build, copy binaries to dist/
scripts/deploy-one.js               now also deploys a binary without .bc (dist/<name>)
lib/hash-lock.ts                    impl = "js" | "rust" | "lean" on every helper (default js)
scripts/hash-lock.ts                pnpm hash-lock ... --impl rust|lean
tests/offline/hash-lock-rs.test.ts  12 cases x 3 versions, exit codes + cycles, binary sizes
tests/devnet/hash-lock-rs.test.ts   73 vs 108 CKB, lock under 3 versions, 12 / 11, unlock, cycle ratio
```

| Suite | Tests | What it proves |
| --- | --- | --- |
| `offline/hash-lock-rs` | 13 | Lean < Rust in size; the 3 versions agree on 12 cases (right/wrong/missing/empty witness, bad args, groups, witness position, 257-byte and 1 KB secrets, a witness that is not `WitnessArgs`) |
| `devnet/hash-lock-rs` | 9 | Rust cell 73 CKB vs JS 108; 3 different locks for one secret; each version rejects a wrong secret with 12 and no witness with 11, and opens with the right one; Rust < JS and lean < Rust in cycles |

Test runs, compared to week 5:

```
pnpm test           7 suites, 56 tests passed   (was 6 suites, 43 tests)
pnpm test:devnet    8 suites, 43 tests passed   (was 7 suites, 34 tests)
```

Transactions:

| Chain | What | Hash | Block |
| --- | --- | --- | --- |
| testnet | Deploy hash-lock-lean (10,560 bytes, cell 10,621 CKB) | `0x711882395ce6282a9302a7dbf4128cccc20ee39527da3a17eedd66bea65a6c8f` | 23,363,983 |
| testnet | Lock 200 CKB under the lean lock (args 32 bytes) | `0x641f17d6bd457d2786cdfea7b082e38b2058d41224388fc3fb8549a7c2fdab7e` | 23,364,005 |
| testnet | Unlock with the secret: 12,872 cycles, 1 cell dep, no signature | `0xabf7d1f79d05113431bc05e1f9aea12c7fffb59bba25ae58c96f7bfed656a0ce` | 23,364,009 |

The lean code hash is `0x58585f4d…aede94cf` on both devnet and testnet: with `data2` it is the hash of the file, so the same binary gives the same hash.

## 5. Problems I hit

**The newest `ckb-std` needs a newer Rust.** `ckb-std` 1.1.0 pulls `ckb-gen-types` 1.1.2, which requires rustc 1.95; I had 1.91.1. Older `ckb-gen-types` versions still needed 1.92+.
I pinned 1.95.0 in `rust/rust-toolchain.toml`, so only that folder uses it. This also makes the build reproducible, which matters because the code hash is the hash of the binary.

**`LLVM ERROR: Cannot select … AtomicLoadAdd`.** My first version used `high_level::load_script()`, which returns data in `bytes::Bytes`. `Bytes` counts references with atomic instructions, while the build flags have `-a` because CKB-VM has no atomic extension. I read with `syscalls::*` into a `Vec` and parsed with molecule readers instead. I checked the binary with `llvm-objdump`: no `amo`/`lr`/`sc` instructions.

**`no global memory allocator found` in the lean version.** Even with no heap, ckb-std links the `alloc` crate, so the linker needs some allocator. I added one that always returns null: if anything ever allocates, the script fails instead of quietly growing a heap.

**Not enough testnet CKB.** The wallet had 4,796 CKB, and the lean deploy needs about 10,621. I claimed 100,000 CKB from the faucet (tx `0xc86e1500…f8ec0b`). Its limit is 300,000 CKB per address per month. I deployed only the lean version on testnet. The full Rust version would have cost 21,813 CKB and shows nothing new on chain.

**`pnpm test:devnet -- <file>` runs every suite.** The `--` is passed on to jest as the end of its options, so the file filter is ignored. I ran `pnpm exec jest tests/devnet/hash-lock-rs.test.ts --runInBand` instead.

## 6. Environment

- macOS 27.0.1, Apple M1 Pro (arm64)
- Node v24.10.0, pnpm 10.11.0, OffCKB 0.4.13, ckb-debugger 1.1.1
- Rust 1.95.0 (pinned), target `riscv64imac-unknown-none-elf`, ckb-std 1.1.0, blake2b-ref 0.3.1
- @ckb-ccc/core 1.12.2, ckb-testtool 1.0.5, jest 29 + ts-jest

## 7. Next week

- Script course **Class 3: UDT**, the sUDT standard, RFC 0052 extensions.
- Write my own minimal UDT type script (sum of outputs ≤ sum of inputs, unless the owner is present), in Rust, and rerun the week 3 owner/holder cases on it.
- Still open from week 5: tie the hash-lock unlock to one transaction (secret + signature). I will do it if the UDT work leaves time, otherwise in week 8 together with ckb-debugger.

## 8. Evidence

Building the Rust contracts, sizes, and the RISC-V ELF:

![build rust](images/w6-01-build-rust.png)

JS vs Rust vs lean offline: sizes and the cycle table:

![compare offline](images/w6-02-compare-offline.png)

![compare offline, continued](images/w6-02.01-compare-offline.png)

Deploying both Rust binaries to devnet:

![deploy devnet](images/w6-03-deploy-devnet.png)

One secret, three locks: JS 108 CKB vs Rust 73 CKB:

![info devnet](images/w6-04-info-devnet.png)

Lock, wrong secret, dry run and unlock with the lean lock on devnet:

![lock unlock devnet](images/w6-05-lock-unlock-devnet.png)

The devnet comparison suite, with cycles counted by the node:

![compare devnet](images/w6-06-compare-devnet.png)

Testnet: deploy, lock and unlock with the lean lock:

![deploy testnet](images/w6-07-deploy-testnet.png)

![lock unlock testnet](images/w6-08-lock-unlock-testnet.png)

On the explorer: [unlock tx](https://testnet.explorer.nervos.org/transaction/0xabf7d1f79d05113431bc05e1f9aea12c7fffb59bba25ae58c96f7bfed656a0ce). The lock is my binary, with one cell dep, and the witness is still the secret in plain view:

![explorer](images/w6-09-explorer.png)

## 9. References

- Nervos docs and the Script course listed in section 2
- [ckb-std](https://github.com/nervosnetwork/ckb-std), [ckb-script-templates](https://github.com/nervosnetwork/ckb-script-templates)
- The Rust Programming Language, chapters 4–6
