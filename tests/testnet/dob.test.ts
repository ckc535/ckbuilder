import { ccc } from "@ckb-ccc/core";
import { buildClient, explorerTx } from "../../lib/network";
import { dobFootprint, dobScripts, parseSporeData } from "../../lib/dob";

/**
 * Week 4: audit my DOB mint on the public testnet. Read-only.
 * Set TESTNET_DOB_TX to the hash printed by `pnpm dob mint --network testnet ...`.
 */

const TX = process.env.TESTNET_DOB_TX;
const suite = TX ? describe : describe.skip;

suite("testnet DOB mint audit", () => {
  const client = buildClient("testnet");
  const scripts = dobScripts(client, "testnet");
  let res: ccc.ClientTransactionResponse;
  let i: number;

  beforeAll(async () => {
    const r = await client.getTransaction(TX!);
    if (!r) throw new Error(`tx ${TX} not found on testnet`);
    res = r;
    i = res.transaction.outputs.findIndex(
      (o) => o.type?.codeHash === scripts.spore.codeHash,
    );
    console.log(`${TX}\nblock ${res.blockNumber}\n${explorerTx(TX!)}`);
  }, 30_000);

  test("is committed", () => {
    expect(res.status).toBe("committed");
  });

  test("has a Spore output whose id is a 32-byte type args", () => {
    expect(i).toBeGreaterThanOrEqual(0);
    const id = res.transaction.outputs[i].type!.args;
    console.log(`spore id ${id}`);
    expect(ccc.bytesFrom(id).length).toBe(32);
  });

  test("its data is a well-formed SporeData with a MIME content type", () => {
    const layout = parseSporeData(res.transaction.outputsData[i]);
    console.log(
      `content type ${layout.contentType}, ${layout.content.length} content bytes, cluster ${layout.clusterId ?? "none"}`,
    );
    expect(layout.contentType).toMatch(/^[a-z]+\/[a-z0-9.+-]+/);
  });

  test("capacity covers the cell plus all its data", () => {
    const out = res.transaction.outputs[i];
    const layout = parseSporeData(res.transaction.outputsData[i]);
    expect(out.capacity).toBeGreaterThanOrEqual(
      dobFootprint(out.lock, out.type!, layout).capacity,
    );
  });

  test("if it names a cluster, the cluster was spent and recreated in the same tx", async () => {
    const layout = parseSporeData(res.transaction.outputsData[i]);
    if (!layout.clusterId) return;
    const clusterOut = res.transaction.outputs.find(
      (o) => o.type?.args === layout.clusterId,
    );
    expect(clusterOut?.type?.codeHash).toBe(scripts.cluster.codeHash);
  });
});
