import fs from "node:fs";
import { ccc } from "@ckb-ccc/core";
import { cccA } from "@ckb-ccc/core/advanced";
import { Network } from "./network";
import { FEE_RATE } from "./transfer";
import type { TokenScript } from "./xudt";

/**
 * Week 8: deploy contract code with Type ID (Script course, Class 6), so the
 * code can be upgraded while every cell that uses it keeps the same script.
 *
 * The code cell gets a TYPE script:
 *   { code_hash: 0x…545950455f4944 ("TYPE_ID"), hash_type: type,
 *     args: hashTypeId(first input of the deploy tx, output index) }
 * That args can never be made again (the input is spent), and the built-in
 * Type ID rule allows at most one cell with it per tx side:
 *   create  = no input with it, 1 output  -> args must match the hash
 *   upgrade = 1 input, 1 output           -> data (the code) may change
 *   delete  = 1 input, no output          -> allowed: the code is gone
 *
 * A script that points at the code with { code_hash: hash of that TYPE
 * script, hash_type: type } runs whatever code the live cell holds now.
 * With hash_type data2 the code_hash is the hash of the bytes: fixed forever.
 */

export const TYPE_ID_CODE_HASH =
  "0x00000000000000000000000000000000000000000000000000545950455f4944";

export const typeIdScript = (args: ccc.HexLike): ccc.Script =>
  ccc.Script.from({ codeHash: TYPE_ID_CODE_HASH, hashType: "type", args });

/** Create the code cell: output 0 holds `code`, locked by the signer. */
export async function buildTypeIdDeploy(
  signer: ccc.Signer,
  code: ccc.BytesLike,
): Promise<{ tx: ccc.Transaction; type: ccc.Script }> {
  const { script: lock } = await signer.getRecommendedAddressObj();
  const tx = ccc.Transaction.from({
    // 32 zero bytes for now, so the size (and the capacity) is already right
    outputs: [{ lock, type: typeIdScript(ccc.hexFrom(new Uint8Array(32))) }],
    outputsData: [ccc.hexFrom(code)],
  });
  await tx.completeInputsByCapacity(signer);
  // inputs[0] is known only now. completeFeeBy may append inputs, never
  // replaces the first one, so the id stays valid.
  const type = typeIdScript(ccc.hashTypeId(tx.inputs[0], 0));
  tx.outputs[0].type = type;
  await tx.completeFeeBy(signer, FEE_RATE);
  return { tx, type };
}

/** The live cell that holds the code now (there is at most one). */
export async function findCodeCell(
  client: ccc.Client,
  type: ccc.ScriptLike,
): Promise<ccc.Cell> {
  const cell = await client.findSingletonCellByType(type, true);
  if (!cell)
    throw new Error(`no live cell with Type ID ${ccc.Script.from(type).args}`);
  return cell;
}

/**
 * Replace the code: spend the current code cell, create one with the SAME
 * type script and lock and the new code. Needs the lock owner's signature.
 * `copies` > 1 builds an invalid tx (several cells with one Type ID).
 */
export async function buildTypeIdUpgrade(
  signer: ccc.Signer,
  type: ccc.ScriptLike,
  code: ccc.BytesLike,
  copies = 1,
): Promise<ccc.Transaction> {
  const old = await findCodeCell(signer.client, type);
  const out = { lock: old.cellOutput.lock, type };
  const tx = ccc.Transaction.from({
    inputs: [{ previousOutput: old.outPoint }],
    outputs: Array(copies).fill(out),
    outputsData: Array(copies).fill(ccc.hexFrom(code)),
  });
  await tx.completeInputsByCapacity(signer);
  await tx.completeFeeBy(signer, FEE_RATE);
  return tx;
}

/** Spend the code cell and create nothing in its place. */
export async function buildTypeIdDelete(
  signer: ccc.Signer,
  type: ccc.ScriptLike,
): Promise<ccc.Transaction> {
  const old = await findCodeCell(signer.client, type);
  const tx = ccc.Transaction.from({
    inputs: [{ previousOutput: old.outPoint }],
  });
  await tx.completeInputsByCapacity(signer);
  await tx.completeFeeBy(signer, FEE_RATE);
  return tx;
}

/**
 * My week-7 token, but its code found through the Type ID: code_hash is the
 * hash of the Type ID script, so it never changes; the cell dep is whichever
 * cell holds the code right now (looked up through the indexer).
 */
export async function tokenByTypeId(
  client: ccc.Client,
  codeType: ccc.ScriptLike,
  ownerLock: ccc.ScriptLike,
): Promise<TokenScript> {
  const code = await findCodeCell(client, codeType);
  return {
    type: ccc.Script.from({
      codeHash: ccc.Script.from(codeType).hash(),
      hashType: "type",
      args: ccc.Script.from(ownerLock).hash(),
    }),
    cellDeps: [{ outPoint: code.outPoint, depType: "code" }],
  };
}

/** The same token rules pinned to exact bytes (hash_type data2). */
export function tokenByData(
  code: ccc.BytesLike,
  codeCell: ccc.OutPointLike,
  ownerLock: ccc.ScriptLike,
): TokenScript {
  return {
    type: ccc.Script.from({
      codeHash: ccc.hashCkb(code),
      hashType: "data2",
      args: ccc.Script.from(ownerLock).hash(),
    }),
    cellDeps: [{ outPoint: codeCell, depType: "code" }],
  };
}

// ---------------------------------------------------------------------------
// deployment/type-id.json: what pnpm type-id deployed, per network

export type TypeIdVersion = {
  label: string;
  txHash: string;
  index: number;
  dataHash: string;
  size: number;
};
export type TypeIdRecord = {
  /** args of the Type ID script = the id */
  args: string;
  /** hash of the Type ID script = the code_hash users put in their scripts */
  codeHash: string;
  versions: TypeIdVersion[];
};
type RecordFile = Partial<Record<Network, Record<string, TypeIdRecord>>>;

export const RECORD_FILE = "deployment/type-id.json";

export function readRecords(): RecordFile {
  return fs.existsSync(RECORD_FILE)
    ? JSON.parse(fs.readFileSync(RECORD_FILE, "utf8"))
    : {};
}

export function readRecord(network: Network, name: string): TypeIdRecord {
  const r = readRecords()[network]?.[name];
  if (!r)
    throw new Error(
      `${name} has no Type ID deployment on ${network} in ${RECORD_FILE}: pnpm type-id deploy first`,
    );
  return r;
}

export function writeRecord(
  network: Network,
  name: string,
  rec: TypeIdRecord,
): void {
  const all = readRecords();
  all[network] = { ...all[network], [name]: rec };
  fs.writeFileSync(RECORD_FILE, JSON.stringify(all, null, 2) + "\n");
}

// ---------------------------------------------------------------------------
// ckb-debugger mock transactions (Script course, Class 5)

type MockCell = {
  outPoint: ccc.OutPointLike;
  output: ccc.CellOutputLike;
  data: ccc.HexLike;
};

/**
 * A transaction in the JSON format of `ckb-debugger --tx-file`: the tx plus
 * every cell it reads (inputs and cell deps), so the debugger needs no node.
 * Inputs may be made up: only the script group you pick is run.
 */
export function mockTx(
  tx: ccc.Transaction,
  inputs: MockCell[],
  deps: MockCell[],
) {
  const T = cccA.JsonRpcTransformers;
  const cell = (c: MockCell) => ({
    output: T.cellOutputFrom(c.output),
    data: ccc.hexFrom(c.data),
    header: null,
  });
  return {
    mock_info: {
      inputs: inputs.map((c, i) => ({
        input: T.cellInputFrom(tx.inputs[i]),
        ...cell(c),
      })),
      cell_deps: deps.map((c, i) => ({
        cell_dep: T.cellDepFrom(tx.cellDeps[i]),
        ...cell(c),
      })),
      header_deps: [],
    },
    tx: T.transactionFrom(tx),
  };
}
