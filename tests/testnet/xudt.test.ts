import { ccc } from "@ckb-ccc/core";
import { buildClient, explorerTx } from "../../lib/network";
import { decodeAmount } from "../../lib/xudt";
import { minCapacity } from "../../lib/cell-data";

/**
 * Week 3: audit my xUDT issuance on the public testnet. Read-only.
 * Set TESTNET_XUDT_TX to the hash printed by `pnpm xudt issue --network testnet`.
 */

const TX = process.env.TESTNET_XUDT_TX;
const suite = TX ? describe : describe.skip;

suite("testnet xUDT issuance audit", () => {
  const client = buildClient("testnet");
  let res: ccc.ClientTransactionResponse;
  let xudt: ccc.Script;

  beforeAll(async () => {
    const r = await client.getTransaction(TX!);
    if (!r) throw new Error(`tx ${TX} not found on testnet`);
    res = r;
    xudt = await ccc.Script.fromKnownScript(client, ccc.KnownScript.XUdt, "0x");
    console.log(`${TX}\nblock ${res.blockNumber}\n${explorerTx(TX!)}`);
  }, 30_000);

  test("is committed", () => {
    expect(res.status).toBe("committed");
  });

  test("output #0 is an xUDT cell with a u128 amount", () => {
    const out = res.transaction.outputs[0];
    expect(out.type?.codeHash).toBe(xudt.codeHash);
    const amount = decodeAmount(res.transaction.outputsData[0]);
    console.log(`issued amount: ${amount}`);
    expect(amount).toBeGreaterThan(0n);
    expect(out.capacity).toBeGreaterThanOrEqual(
      minCapacity(out.lock, res.transaction.outputsData[0], out.type),
    );
  });

  test("owner mode: an input's lock hash equals the type args", async () => {
    const tokenId = res.transaction.outputs[0].type!.args;
    const inputLocks: string[] = [];
    for (const input of res.transaction.inputs) {
      await input.completeExtraInfos(client);
      inputLocks.push(input.cellOutput!.lock.hash());
    }
    console.log(`token id ${tokenId}\ninput lock hashes ${inputLocks.join(", ")}`);
    expect(inputLocks).toContain(tokenId);
  }, 30_000);

  test("no token inputs: the supply was created from nothing", async () => {
    for (const input of res.transaction.inputs) {
      expect(input.cellOutput!.type?.codeHash).not.toBe(xudt.codeHash);
    }
  });
});
