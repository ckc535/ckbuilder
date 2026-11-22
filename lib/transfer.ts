import { ccc } from "@ckb-ccc/core";

/**
 * Shannons per 1000 bytes. Passed explicitly because a fresh devnet has no
 * fee_rate_statistics, and CCC's default lookup then fails.
 */
export const FEE_RATE = 1000;

/** 1 CKB = 10^8 shannons. */
export const SHANNONS_PER_CKB = 100_000_000n;

/**
 * CKB amount -> shannons.
 * Note: ccc.fixedPointFrom(100) is 100 CKB, but ccc.fixedPointFrom(100n) is
 * 100 *shannons* (a bigint is treated as already scaled). Passing a string
 * keeps the meaning obvious.
 */
export const ckb = (amount: number | string): bigint =>
  ccc.fixedPointFrom(String(amount));

export const fmtCkb = (shannons: bigint): string =>
  `${ccc.fixedPointToString(shannons)} CKB`;

/**
 * Minimum capacity a plain secp256k1 cell can hold: every byte of the cell
 * costs 1 CKB, including the 8-byte capacity field itself.
 *   capacity 8 + lock.code_hash 32 + lock.hash_type 1 + lock.args 20 = 61 bytes
 */
export const occupiedCkb = (lock: ccc.ScriptLike, dataBytes = 0): number => {
  const args = ccc.bytesFrom(lock.args).length;
  return 8 + 32 + 1 + args + dataBytes;
};

/**
 * Build (but do not send) a transfer: one output to the recipient, then let
 * CCC pick inputs and append a change cell back to the sender.
 */
export async function buildTransfer(
  signer: ccc.Signer,
  toAddress: string,
  amountCkb: number | string,
  feeRate = 1000,
): Promise<ccc.Transaction> {
  const { script: toLock } = await ccc.Address.fromString(
    toAddress,
    signer.client,
  );

  const tx = ccc.Transaction.from({
    outputs: [{ lock: toLock, capacity: ckb(amountCkb) }],
  });

  await tx.completeInputsByCapacity(signer);
  await tx.completeFeeBy(signer, feeRate);
  return tx;
}
