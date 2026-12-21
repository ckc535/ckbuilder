import { ccc } from "@ckb-ccc/core";
import { FEE_RATE } from "./transfer";

/**
 * Week 3: "Create a Fungible Token" with xUDT (RFC 0052).
 *
 *  - type.args = owner lock hash (32 bytes). It names the token: think of it
 *    as the token's id. No extension flags are used here.
 *  - cell data starts with the amount as a 16-byte little-endian u128.
 *  - owner mode: an input whose lock hash equals type.args is present.
 *    Only then may outputs hold more tokens than inputs (minting).
 *    Without the owner, outputs <= inputs: moving and burning only.
 *
 * Week 7: the same cells work with my own token script (lib/simple-udt.ts),
 * which keeps exactly this layout. buildIssue / buildTokenSend take an
 * optional `token` ({ type, cellDeps }); without it they use xUDT.
 */

/** A token family other than xUDT: its type script and the cell deps it needs. */
export type TokenScript = { type: ccc.Script; cellDeps: ccc.CellDepLike[] };

async function addTokenDeps(
  tx: ccc.Transaction,
  client: ccc.Client,
  token?: TokenScript,
) {
  if (token) tx.addCellDeps(...token.cellDeps);
  else await tx.addCellDepsOfKnownScripts(client, ccc.KnownScript.XUdt);
}

export const U128_MAX = (1n << 128n) - 1n;

export const encodeAmount = (amount: ccc.NumLike): ccc.Hex => {
  const n = ccc.numFrom(amount);
  if (n < 0n || n > U128_MAX)
    throw new Error(`amount ${n} does not fit in u128`);
  return ccc.hexFrom(ccc.numLeToBytes(n, 16));
};

export const decodeAmount = (data: ccc.BytesLike): bigint =>
  ccc.numLeFromBytes(ccc.bytesFrom(data).slice(0, 16));

/** The xUDT type script of the token owned by `ownerLock`. */
export async function tokenType(
  client: ccc.Client,
  ownerLock: ccc.ScriptLike,
): Promise<ccc.Script> {
  const owner = ccc.Script.from(ownerLock);
  return ccc.Script.fromKnownScript(client, ccc.KnownScript.XUdt, owner.hash());
}

/** Owner creates `amount` tokens from nothing in one cell locked to `toLock`. */
export async function buildIssue(
  owner: ccc.Signer,
  toLock: ccc.ScriptLike,
  amount: ccc.NumLike,
  /** week 7: issue my own token instead of xUDT (its type = owner's token) */
  token?: TokenScript,
): Promise<ccc.Transaction> {
  const { script: ownerLock } = await owner.getRecommendedAddressObj();
  const type = token?.type ?? (await tokenType(owner.client, ownerLock));
  const tx = ccc.Transaction.from({
    outputs: [{ lock: toLock, type }],
    outputsData: [encodeAmount(amount)],
  });
  await addTokenDeps(tx, owner.client, token);
  // The owner's own CKB cell as input is what puts the tx in owner mode.
  await tx.completeInputsByCapacity(owner);
  await tx.completeFeeBy(owner, FEE_RATE);
  return tx;
}

/**
 * Move tokens: `parts` are [lock, amount] outputs. Token inputs are taken
 * from the signer; what is left over goes back to the signer as token change.
 * `extra` adds tokens out of thin air, to check that only the owner may.
 */
export async function buildTokenSend(
  holder: ccc.Signer,
  type: ccc.ScriptLike,
  parts: [ccc.ScriptLike, bigint][],
  extra = 0n,
  /** outputs of OTHER tokens to put in the same tx: [lock, type, amount] */
  others: [ccc.ScriptLike, ccc.ScriptLike, bigint][] = [],
  /** week 7: cell deps of my own token script instead of xUDT's */
  cellDeps?: ccc.CellDepLike[],
): Promise<ccc.Transaction> {
  const { script: me } = await holder.getRecommendedAddressObj();
  const tx = ccc.Transaction.from({
    outputs: [
      ...parts.map(([lock]) => ({ lock, type })),
      ...others.map(([lock, otherType]) => ({ lock, type: otherType })),
    ],
    outputsData: [
      ...parts.map(([, amount]) => encodeAmount(amount)),
      ...others.map(([, , amount]) => encodeAmount(amount)),
    ],
  });
  await addTokenDeps(
    tx,
    holder.client,
    cellDeps ? { type: ccc.Script.from(type), cellDeps } : undefined,
  );
  await tx.completeInputsByUdt(holder, type);

  const change =
    (await tx.getInputsUdtBalance(holder.client, type)) -
    tx.getOutputsUdtBalance(type) +
    extra;
  if (change > 0n) {
    tx.addOutput({ lock: me, type }, encodeAmount(change));
  }
  await tx.completeInputsByCapacity(holder);
  await tx.completeFeeBy(holder, FEE_RATE);
  return tx;
}

/** Sum of a lock's balance of one token, read through the indexer. */
export async function tokenBalance(
  client: ccc.Client,
  lock: ccc.ScriptLike,
  type: ccc.ScriptLike,
): Promise<bigint> {
  const exact = ccc.Script.from(type);
  let total = 0n;
  // The indexer matches type args by PREFIX, so a token with the same owner
  // plus extension flags (args = owner hash + 4 bytes) shows up too: compare
  // the whole script. Cells whose data is shorter than a u128 hold no amount.
  for await (const cell of client.findCellsByLock(lock, exact, true)) {
    if (!cell.cellOutput.type?.eq(exact)) continue;
    if (ccc.bytesFrom(cell.outputData).length < 16) continue;
    total += decodeAmount(cell.outputData);
  }
  return total;
}
