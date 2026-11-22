import { ccc } from "@ckb-ccc/core";
import { FEE_RATE, SHANNONS_PER_CKB } from "./transfer";

/**
 * Week 3: "Store Data on Cell".
 *
 * A cell's data does not live inside CellOutput. It sits in the parallel
 * `outputs_data` array, so `CellOutput.occupiedSize` stays 61 for a plain
 * secp256k1 cell whatever you store. The capacity the chain demands is
 * occupiedSize + data.length (1 CKB per byte).
 */

export const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

/** Minimum capacity (in shannons) for a cell with this lock/type and data. */
export function minCapacity(
  lock: ccc.ScriptLike,
  data: ccc.BytesLike,
  type?: ccc.ScriptLike,
): bigint {
  const output = ccc.CellOutput.from({ capacity: 0, lock, type });
  const bytes = output.occupiedSize + ccc.bytesFrom(data).length;
  return BigInt(bytes) * SHANNONS_PER_CKB;
}

/**
 * Build a tx that writes `data` into a new cell locked to the signer.
 * `shortBy` lowers the capacity below the minimum, to ask the node whether
 * the minimum is really enforced.
 */
export async function buildWriteData(
  signer: ccc.Signer,
  data: ccc.BytesLike,
  shortBy = 0n,
): Promise<ccc.Transaction> {
  const { script: lock } = await signer.getRecommendedAddressObj();
  const tx = ccc.Transaction.from({
    outputs: [{ lock, capacity: minCapacity(lock, data) - shortBy }],
    outputsData: [ccc.hexFrom(data)],
  });
  await tx.completeInputsByCapacity(signer);
  await tx.completeFeeBy(signer, FEE_RATE);
  return tx;
}

/**
 * Cells cannot be edited. "Updating" the data means consuming the old cell
 * and creating a new one; its out point (tx hash + index) changes, and any
 * capacity freed by shorter data comes back as change.
 */
export async function buildRewriteData(
  signer: ccc.Signer,
  old: ccc.OutPointLike,
  data: ccc.BytesLike,
): Promise<ccc.Transaction> {
  const { script: lock } = await signer.getRecommendedAddressObj();
  const tx = ccc.Transaction.from({
    inputs: [{ previousOutput: old }],
    outputs: [{ lock, capacity: minCapacity(lock, data) }],
    outputsData: [ccc.hexFrom(data)],
  });
  await tx.completeInputsByCapacity(signer);
  await tx.completeFeeBy(signer, FEE_RATE);
  return tx;
}
