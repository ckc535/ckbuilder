import { ccc } from "@ckb-ccc/core";
import { buildClient, explorerTx } from "../../lib/network";
import { ledgerOf, printLedger } from "../../lib/ledger";

/**
 * Week 2: audit a transfer that is already on the public testnet.
 * Read-only, no private key needed. Set TESTNET_TRANSFER_TX in .env to the
 * hash printed by `pnpm transfer --network testnet ...`.
 */

const TX = process.env.TESTNET_TRANSFER_TX;
const suite = TX ? describe : describe.skip;

suite("testnet transfer audit", () => {
  const client = buildClient("testnet");
  let res: ccc.ClientTransactionResponse;

  beforeAll(async () => {
    const r = await client.getTransaction(TX!);
    if (!r) throw new Error(`tx ${TX} not found on testnet`);
    res = r;
    console.log(`${TX}\nblock ${res.blockNumber}\n${explorerTx(TX!)}`);
  }, 30_000);

  test("is committed in a block", () => {
    expect(res.status).toBe("committed");
    expect(res.blockNumber).toBeDefined();
  });

  test("shape: recipient output + change output", () => {
    const tx = res.transaction;
    expect(tx.inputs.length).toBeGreaterThanOrEqual(1);
    expect(tx.outputs).toHaveLength(2);
    // change goes back to whoever owned the first input
    expect(tx.outputs[1].lock.args).not.toBe(tx.outputs[0].lock.args);
  });

  test("fee = sum(inputs) - sum(outputs), and it is tiny", async () => {
    const ledger = await ledgerOf(client, res.transaction);
    console.log(printLedger(ledger, "testnet transfer"));
    expect(ledger.fee).toBeGreaterThan(0n);
    expect(ledger.fee).toBeLessThan(100_000n); // < 0.001 CKB
    // change cell is locked to the same owner as the spent input
    expect(res.transaction.outputs[1].lock.args).toBe(ledger.inputs[0].lockArgs);
  }, 30_000);

  test("inputs are dead, the recipient cell was created", async () => {
    for (const input of res.transaction.inputs) {
      expect(await client.getCellLive(input.previousOutput)).toBeUndefined();
    }
    // May become dead later if the recipient spends it, so only log it.
    const out0 = await client.getCellLive({ txHash: TX!, index: 0 });
    console.log(`output #0 is ${out0 ? "live" : "already spent"}`);
  }, 30_000);
});
