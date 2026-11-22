import { ccc } from "@ckb-ccc/core";
import { buildClient, buildHolderSigner, buildSigner } from "../../lib/network";
import { ckb, FEE_RATE } from "../../lib/transfer";

/**
 * Week 3 (RFC 0022, script groups): inputs with an identical lock form one
 * group and the lock runs once per group, not once per cell.
 * Measured with the cycle count returned by a dry run.
 * The consequence for script authors is shown in tests/offline/size-cap.
 */

async function plainCells(client: ccc.Client, lock: ccc.Script, n: number) {
  const cells: ccc.Cell[] = [];
  for await (const c of client.findCellsByLock(lock, null, true)) {
    // plain = no type script and no data, so only the lock runs
    if (c.outputData === "0x" && !c.cellOutput.type) cells.push(c);
    if (cells.length === n) break;
  }
  return cells;
}

/** Spend exactly these cells back to their owners, return dry-run cycles. */
async function cyclesFor(client: ccc.Client, signers: ccc.Signer[], cells: ccc.Cell[]) {
  let tx = ccc.Transaction.from({
    inputs: cells.map((c) => ({ previousOutput: c.outPoint })),
  });
  for (const c of cells) tx.addOutput({ lock: c.cellOutput.lock, capacity: ckb(100) });
  // reserve every signer's witness before the fee is sized
  for (const s of signers) tx = await s.prepareTransaction(tx);
  await tx.completeFeeBy(signers[0], FEE_RATE);
  let signed = tx;
  for (const s of signers) signed = await s.signTransaction(signed);
  return client.sendTransactionDry(signed);
}

describe("script groups (devnet)", () => {
  const client = buildClient("devnet");
  const owner = buildSigner(client, "devnet");
  const holder = buildHolderSigner(client);
  let ownerLock: ccc.Script;
  let holderLock: ccc.Script;

  beforeAll(async () => {
    ownerLock = (await owner.getRecommendedAddressObj()).script;
    holderLock = (await holder.getRecommendedAddressObj()).script;
    // make sure the owner has at least 5 plain cells to spend
    if ((await plainCells(client, ownerLock, 5)).length < 5) {
      const tx = ccc.Transaction.from({
        outputs: [1, 2, 3, 4, 5].map(() => ({ lock: ownerLock, capacity: ckb(1000) })),
      });
      await tx.completeInputsByCapacity(owner);
      await tx.completeFeeBy(owner, FEE_RATE);
      await client.waitTransaction(await owner.sendTransaction(tx), 0, 60_000);
    }
  }, 90_000);

  // Not exactly equal: the lock loads every input of its group, and the cost
  // of one secp256k1 verification varies by a few percent with the message
  // being signed. A second run of the lock would add ~1.6M cycles instead.
  test("1 to 5 inputs under one lock: the lock runs once", async () => {
    const cells = await plainCells(client, ownerLock, 5);
    const results: bigint[] = [];
    for (const n of [1, 2, 3, 4, 5]) {
      const c = await cyclesFor(client, [owner], cells.slice(0, n));
      const diff = n === 1 ? "" : `  (${c - results[0]} vs 1 input)`;
      console.log(`${n} input(s), 1 lock group  -> ${c} cycles${diff}`);
      results.push(c);
    }
    for (const c of results.slice(1)) {
      const diff = c > results[0] ? c - results[0] : results[0] - c;
      expect(diff).toBeLessThan(results[0] / 20n); // within 5%, not +100%
    }
  }, 90_000);

  test("2 inputs under 2 different locks = 2 groups = about twice the cycles", async () => {
    const [mine] = await plainCells(client, ownerLock, 1);
    const [theirs] = await plainCells(client, holderLock, 1);
    const one = await cyclesFor(client, [owner], [mine]);
    const two = await cyclesFor(client, [owner, holder], [mine, theirs]);
    console.log(`1 group -> ${one} cycles, 2 groups -> ${two} cycles`);
    expect(two).toBeGreaterThan((one * 18n) / 10n);
  }, 60_000);
});
