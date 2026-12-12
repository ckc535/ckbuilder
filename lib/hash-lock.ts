import { ccc, hashTypeToBytes, hexFrom } from "@ckb-ccc/core";
import scripts from "../deployment/scripts.json";
import systemScripts from "../deployment/system-scripts.json";
import { Network } from "./network";
import { FEE_RATE } from "./transfer";

/**
 * Week 5: Build a Simple Lock. Helpers around contracts/hash-lock.
 *
 *  lock   = ckb_js_vm script whose args = 0x0000 | hash-lock code hash | hash type | blake2b(secret)
 *  unlock = spend the cell with WitnessArgs.lock = secret. No signature at all:
 *           the fee is taken out of the unlocked capacity itself.
 *
 * Week 6: the same lock in Rust (rust/contracts/hash-lock, deployed as
 * "hash-lock-rs", or the smaller "hash-lock-lean-rs"). Pass impl = "rust" or
 * "lean": the binary IS the lock, so
 *   lock = { code_hash: hash of hash-lock-rs, args: blake2b(secret) }   (32-byte args)
 * and only one cell dep. Every helper defaults to "js" (week 5).
 */

export type Impl = "js" | "rust" | "lean";
const RECORD: Record<Impl, string> = {
  js: "hash-lock.bc",
  rust: "hash-lock-rs", // rust/contracts/hash-lock: ckb-std high level + molecule
  lean: "hash-lock-lean-rs", // rust/contracts/hash-lock-lean: no heap, no molecule
};

type Deployed = {
  codeHash: string;
  hashType: string;
  cellDeps: { cellDep: ccc.CellDepLike }[];
};

function deployment(
  network: Network,
  impl: Impl = "js",
): { jsVm: Deployed; code: Deployed } {
  const name = RECORD[impl];
  const code = (scripts as Record<string, Record<string, Deployed>>)[network]?.[
    name
  ];
  if (!code) {
    throw new Error(
      `${name} is not deployed on ${network}: pnpm deploy:one ${impl === "js" ? "hash-lock" : name} --network ${network}`,
    );
  }
  // ckb_js_vm is a system script on devnet; on testnet it is the public deployment
  const jsVm =
    network === "devnet"
      ? (systemScripts.devnet.ckb_js_vm!.script as Deployed)
      : (systemScripts.testnet.ckb_js_vm!.script as Deployed);
  return { jsVm, code };
}

export const secretHash = (secret: ccc.BytesLike): ccc.Hex =>
  ccc.hashCkb(secret);

/** The lock script for "whoever knows the preimage of `hash`". */
export function hashLockScript(
  network: Network,
  hash: ccc.HexLike,
  impl: Impl = "js",
): ccc.Script {
  const { jsVm, code } = deployment(network, impl);
  if (impl !== "js")
    return ccc.Script.from({
      codeHash: code.codeHash,
      hashType: code.hashType as ccc.HashType,
      args: hexFrom(hash),
    });
  return ccc.Script.from({
    codeHash: jsVm.codeHash,
    hashType: jsVm.hashType as ccc.HashType,
    args: hexFrom(
      "0x0000" +
        code.codeHash.slice(2) +
        hexFrom(hashTypeToBytes(code.hashType as ccc.HashType)).slice(2) +
        hexFrom(hash).slice(2),
    ),
  });
}

export function hashLockCellDeps(
  network: Network,
  impl: Impl = "js",
): ccc.CellDepLike[] {
  const { jsVm, code } = deployment(network, impl);
  const deps =
    impl !== "js" ? code.cellDeps : [...jsVm.cellDeps, ...code.cellDeps];
  return deps.map((d) => d.cellDep);
}

/** Lock `amounts` (one cell each) under hash-lock(hash), paid by `signer`. */
export async function buildLock(
  signer: ccc.Signer,
  network: Network,
  hash: ccc.HexLike,
  amounts: bigint[],
  impl: Impl = "js",
) {
  const lock = hashLockScript(network, hash, impl);
  const tx = ccc.Transaction.from({
    outputs: amounts.map((capacity) => ({ lock, capacity })),
  });
  await tx.completeInputsByCapacity(signer);
  await tx.completeFeeBy(signer, FEE_RATE);
  return tx;
}

export async function hashLockCells(
  client: ccc.Client,
  network: Network,
  hash: ccc.HexLike,
  impl: Impl = "js",
) {
  const cells: ccc.Cell[] = [];
  for await (const c of client.findCellsByLock(
    hashLockScript(network, hash, impl),
    null,
    true,
  )) {
    cells.push(c);
  }
  return cells;
}

/**
 * Spend `cells` (all under the same hash-lock) to `to`, proving knowledge
 * with `secret` in witness #0. `secret: undefined` leaves the witness out.
 * The fee is subtracted from the single output, so no signer is involved.
 */
export function buildUnlock(
  network: Network,
  cells: ccc.Cell[],
  secret: ccc.BytesLike | undefined,
  to: ccc.ScriptLike,
  impl: Impl = "js",
) {
  const total = cells.reduce((s, c) => s + c.cellOutput.capacity, 0n);
  const tx = ccc.Transaction.from({
    cellDeps: hashLockCellDeps(network, impl),
    inputs: cells.map((c) => ({ previousOutput: c.outPoint })),
    outputs: [{ lock: to, capacity: total }],
    witnesses:
      secret === undefined
        ? []
        : [hexFrom(ccc.WitnessArgs.from({ lock: hexFrom(secret) }).toBytes())],
  });
  tx.outputs[0].capacity = total - tx.estimateFee(FEE_RATE);
  return tx;
}

/** What anyone watching the chain can do: read the secret out of a witness. */
export async function secretFromTx(client: ccc.Client, txHash: ccc.HexLike) {
  const res = await client.getTransaction(txHash);
  if (!res) throw new Error(`tx ${hexFrom(txHash)} not found`);
  for (const w of res.transaction.witnesses) {
    if (w === "0x") continue;
    try {
      const lock = ccc.WitnessArgs.fromBytes(w).lock;
      if (lock) return lock;
    } catch {
      // not a WitnessArgs
    }
  }
  return undefined;
}
