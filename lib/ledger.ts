import { ccc } from "@ckb-ccc/core";

export type CellLine = {
  index: number;
  capacity: bigint;
  lockArgs: string;
};

export type TxLedger = {
  inputs: CellLine[];
  outputs: CellLine[];
  totalIn: bigint;
  totalOut: bigint;
  /** There is no "fee" field in a CKB transaction: it is inputs - outputs. */
  fee: bigint;
};

/** Resolve every input's previous output so we can see what was spent. */
export async function ledgerOf(
  client: ccc.Client,
  tx: ccc.Transaction,
): Promise<TxLedger> {
  const inputs: CellLine[] = [];
  for (const [index, input] of tx.inputs.entries()) {
    await input.completeExtraInfos(client);
    if (!input.cellOutput) {
      throw new Error(`cannot resolve input #${index}`);
    }
    inputs.push({
      index,
      capacity: input.cellOutput.capacity,
      lockArgs: input.cellOutput.lock.args,
    });
  }

  const outputs: CellLine[] = tx.outputs.map((o, index) => ({
    index,
    capacity: o.capacity,
    lockArgs: o.lock.args,
  }));

  const totalIn = inputs.reduce((s, c) => s + c.capacity, 0n);
  const totalOut = outputs.reduce((s, c) => s + c.capacity, 0n);
  return { inputs, outputs, totalIn, totalOut, fee: totalIn - totalOut };
}

/** Pretty print a ledger, used by the CLI and by tests that log evidence. */
export function printLedger(l: TxLedger, label = "transaction"): string {
  const ckb = (s: bigint) => ccc.fixedPointToString(s).padStart(22);
  const lines = [`-- ${label} --`];
  for (const c of l.inputs) {
    lines.push(`  in  #${c.index} ${ckb(c.capacity)} CKB  lock ${c.lockArgs}`);
  }
  for (const c of l.outputs) {
    lines.push(`  out #${c.index} ${ckb(c.capacity)} CKB  lock ${c.lockArgs}`);
  }
  lines.push(`  fee    ${ckb(l.fee)} CKB  (${l.fee} shannons)`);
  return lines.join("\n");
}
