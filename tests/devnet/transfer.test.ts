import { ccc } from "@ckb-ccc/core";
import { buildClient, buildSigner } from "../../lib/network";
import { buildTransfer, ckb, occupiedCkb } from "../../lib/transfer";
import { ledgerOf, printLedger } from "../../lib/ledger";

/**
 * Week 2: the "Transfer CKB" tutorial, checked instead of trusted.
 * Needs `offckb node` and PRIVATE_KEY (offckb account #0 works).
 */

// offckb devnet account #1 (public test account, see `offckb accounts`)
const RECIPIENT =
  process.env.DEVNET_RECIPIENT ??
  "ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqt435c3epyrupszm7khk6weq5lrlyt52lg48ucew";

describe("transfer CKB on devnet", () => {
  const client = buildClient("devnet");
  const signer = buildSigner(client, "devnet");

  test("100 CKB: one recipient cell, one change cell, fee = in - out", async () => {
    const { script: me } = await signer.getRecommendedAddressObj();
    const { script: to } = await ccc.Address.fromString(RECIPIENT, client);

    const tx = await buildTransfer(signer, RECIPIENT, 100);
    const ledger = await ledgerOf(client, tx);
    console.log(printLedger(ledger, "devnet transfer (before send)"));

    expect(ledger.outputs).toHaveLength(2);
    expect(ledger.outputs[0].capacity).toBe(ckb(100));
    expect(tx.outputs[0].lock.eq(to)).toBe(true);
    expect(tx.outputs[1].lock.eq(me)).toBe(true); // change comes back to me
    expect(ledger.fee).toBeGreaterThan(0n);
    expect(ledger.fee).toBeLessThan(ckb("0.001"));
    expect(await tx.getFee(client)).toBe(ledger.fee);

    const hash = await signer.sendTransaction(tx);
    const res = await client.waitTransaction(hash, 0, 60_000);
    expect(res?.status).toBe("committed");
    console.log(`committed ${hash} at block ${res?.blockNumber}`);

    // Inputs are consumed, not "debited": they are dead now.
    for (const input of tx.inputs) {
      expect(await client.getCellLive(input.previousOutput)).toBeUndefined();
    }
    // The recipient's new cell is live.
    const created = await client.getCellLive({ txHash: hash, index: 0 });
    expect(created?.cellOutput.capacity).toBe(ckb(100));
  }, 90_000);

  test("minimum cell size for a secp256k1 lock is 61 bytes = 61 CKB", async () => {
    const { script: to } = await ccc.Address.fromString(RECIPIENT, client);
    expect(occupiedCkb(to)).toBe(61);
  });

  // Dry-run so the suite can be re-run: a real send of the same tx twice
  // would be rejected as a duplicate, which has nothing to do with capacity.
  test.each([
    [60, false],
    [61, true],
  ])("node verdict for a %i CKB output (accept=%s)", async (amount, accept) => {
    const tx = await buildTransfer(signer, RECIPIENT, amount);
    const signed = await signer.signTransaction(tx);
    const outcome = await client.sendTransactionDry(signed).then(
      () => "ACCEPTED",
      (e: Error) => `REJECTED ${e.message.split("\n")[0]}`,
    );
    console.log(`${amount} CKB -> ${outcome}`);

    if (accept) {
      expect(outcome).toBe("ACCEPTED");
    } else {
      expect(outcome).toMatch(/InsufficientCellCapacity/);
    }
  });
});
