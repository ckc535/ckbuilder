/**
 * Week 5: lock CKB with my own hash-lock, and open it again.
 *
 *   pnpm hash-lock info   --secret "open sesame"               hash, lock script, address
 *   pnpm hash-lock lock   --secret "open sesame" --amount 300  [--network ..]
 *   pnpm hash-lock list   --secret "open sesame"               cells under that lock
 *   pnpm hash-lock unlock --secret "open sesame" [--to ckt1..] [--dry]
 *   pnpm hash-lock peek   <tx hash>                            read the secret out of a tx
 *
 * `unlock` needs no private key at all: only the secret.
 *
 * Week 6: --impl rust | lean picks a Rust build of the same lock
 * (hash-lock-rs / hash-lock-lean-rs) instead of the JS one, e.g.
 *   pnpm hash-lock lock --impl rust --secret "x" --amount 200
 */
import { parseArgs } from "node:util";
import { ccc } from "@ckb-ccc/core";
import { buildClient, buildSigner, explorerTx, Network } from "../lib/network";
import { ckb, fmtCkb } from "../lib/transfer";
import {
  buildLock,
  buildUnlock,
  hashLockCells,
  hashLockScript,
  Impl,
  secretFromTx,
  secretHash,
} from "../lib/hash-lock";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    network: { type: "string", default: "devnet" },
    secret: { type: "string" },
    amount: { type: "string" },
    to: { type: "string" },
    dry: { type: "boolean", default: false },
    impl: { type: "string", default: "js" },
  },
});

async function main() {
  const cmd = positionals[0] ?? "info";
  const network = values.network as Network;
  if (network !== "devnet" && network !== "testnet")
    throw new Error("--network must be devnet or testnet");
  const client = buildClient(network);
  const impl = values.impl as Impl;
  const NAMES: Record<Impl, string> = {
    js: "JS (ckb-js-vm + hash-lock.bc)",
    rust: "Rust (hash-lock-rs)",
    lean: "Rust lean (hash-lock-lean-rs)",
  };
  if (!(impl in NAMES)) throw new Error("--impl must be js, rust or lean");
  console.log(`network : ${network}`);
  console.log(`impl    : ${NAMES[impl]}`);

  if (cmd === "peek") {
    const tx = positionals[1];
    if (!tx) throw new Error("usage: pnpm hash-lock peek <tx hash>");
    const s = await secretFromTx(client, tx);
    if (!s) return console.log("no WitnessArgs.lock in that tx");
    console.log(
      `WitnessArgs.lock = ${s}\nas text          = "${ccc.bytesTo(s, "utf8")}"`,
    );
    console.log(`blake2b          = ${secretHash(s)}`);
    return;
  }

  if (values.secret === undefined) throw new Error("--secret is required");
  const secret = ccc.bytesFrom(values.secret, "utf8");
  const hash = secretHash(secret);
  const lock = hashLockScript(network, hash, impl);

  console.log(`secret  : "${values.secret}" (${secret.length} bytes)`);
  console.log(`hash    : ${hash}`);
  console.log(`lock    : code_hash ${lock.codeHash} (${lock.hashType})`);
  console.log(
    `          args ${lock.args.slice(0, 74)}… (${ccc.bytesFrom(lock.args).length} bytes)`,
  );
  console.log(`address : ${ccc.Address.fromScript(lock, client).toString()}`);
  const minCell = ccc.CellOutput.from({ lock, capacity: 0n }).occupiedSize;
  console.log(`minimum : ${minCell} CKB per cell\n`);

  if (cmd === "info") return;

  if (cmd === "list") {
    const cells = await hashLockCells(client, network, hash, impl);
    for (const c of cells)
      console.log(
        `  ${c.outPoint.txHash}:${c.outPoint.index}  ${fmtCkb(c.cellOutput.capacity)}`,
      );
    console.log(`${cells.length} cell(s)`);
    return;
  }

  let tx: ccc.Transaction;
  let send: (tx: ccc.Transaction) => Promise<ccc.Hex>;

  if (cmd === "lock") {
    if (!values.amount) throw new Error("--amount is required");
    const signer = buildSigner(client, network);
    tx = await buildLock(
      signer,
      network,
      hash,
      [ckb(Number(values.amount))],
      impl,
    );
    send = (t) => signer.sendTransaction(t);
  } else if (cmd === "unlock") {
    const cells = await hashLockCells(client, network, hash, impl);
    if (cells.length === 0)
      throw new Error("nothing is locked under this secret");
    const to = values.to
      ? (await ccc.Address.fromString(values.to, client)).script
      : (await buildSigner(client, network).getRecommendedAddressObj()).script;
    tx = buildUnlock(network, cells, secret, to, impl);
    send = (t) => client.sendTransaction(t); // no signature: the secret is the proof
    console.log(`unlocking ${cells.length} cell(s) with 1 witness`);
  } else {
    throw new Error(
      `unknown command ${cmd}: info | lock | list | unlock | peek`,
    );
  }

  const fee = await tx.getFee(client);
  tx.inputs.forEach((i, n) =>
    console.log(
      `  in  #${n} ${i.previousOutput.txHash.slice(0, 18)}…:${i.previousOutput.index}`,
    ),
  );
  tx.outputs.forEach((o, n) =>
    console.log(
      `  out #${n} ${fmtCkb(o.capacity).padStart(20)}  ${o.lock.eq(lock) ? "HASH-LOCK" : `lock args ${o.lock.args}`}`,
    ),
  );
  console.log(`  fee ${fee} shannons, witnesses ${tx.witnesses.length}`);

  if (values.dry) {
    // lock txs must be signed before a dry run; unlock txs are complete already
    const ready =
      cmd === "lock"
        ? await buildSigner(client, network).signTransaction(tx)
        : tx;
    return console.log(
      `\ndry run OK, ${await client.sendTransactionDry(ready)} cycles (not sent)`,
    );
  }
  const h = await send(tx);
  console.log(`\nsent ${h}, waiting for commit...`);
  const res = await client.waitTransaction(h, 0, 120_000);
  console.log(`status ${res?.status} at block ${res?.blockNumber}`);
  if (network === "testnet") console.log(explorerTx(h));
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
