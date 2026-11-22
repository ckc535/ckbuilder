import { ccc } from "@ckb-ccc/core";
import { buildClient, buildSigner, DEVNET_RPC } from "../../lib/network";
import { buildRewriteData, buildWriteData, minCapacity, utf8 } from "../../lib/cell-data";
import { ckb, fmtCkb } from "../../lib/transfer";
import { hexToUtf8, rawLiveCell } from "../../lib/raw-rpc";

/**
 * Week 3: "Store Data on Cell", checked against the node.
 * Needs `offckb node` and PRIVATE_KEY.
 */

const TEXT = `ckbuilder week 3 / ${new Date().toISOString()}`;
const SHORTER = "week 3, rewritten";

describe("store data on a cell (devnet)", () => {
  const client = buildClient("devnet");
  const signer = buildSigner(client, "devnet");
  let first: ccc.OutPointLike;

  test("write: capacity is exactly 61 + data length", async () => {
    const data = utf8(TEXT);
    const tx = await buildWriteData(signer, data);
    expect(tx.outputs[0].capacity).toBe(ckb(61 + data.length));

    const hash = await signer.sendTransaction(tx);
    const res = await client.waitTransaction(hash, 0, 60_000);
    expect(res?.status).toBe("committed");
    first = { txHash: hash, index: 0 };
    console.log(
      `wrote ${data.length} bytes in ${hash} @ block ${res?.blockNumber}, ` +
        `locked ${fmtCkb(tx.outputs[0].capacity)}`,
    );
  }, 90_000);

  test("read back over raw get_live_cell, not through the SDK", async () => {
    const raw = await rawLiveCell(DEVNET_RPC, first.txHash as string, 0);
    console.log(`get_live_cell -> ${raw.status}, "${hexToUtf8(raw.data)}"`);
    expect(raw.status).toBe("live");
    expect(hexToUtf8(raw.data)).toBe(TEXT);
    expect(raw.dataHash).toBe(ccc.hashCkb(raw.data));
  }, 30_000);

  test("1 shannon below the minimum is rejected by the node", async () => {
    const tx = await buildWriteData(signer, utf8(TEXT), 1n);
    const verdict = await client
      .sendTransactionDry(await signer.signTransaction(tx))
      .then(
        () => "ACCEPTED",
        (e: Error) => `REJECTED ${e.message.split("\n")[0]}`,
      );
    console.log(`61 + ${utf8(TEXT).length} CKB - 1 shannon -> ${verdict}`);
    expect(verdict).toMatch(/InsufficientCellCapacity/);
  }, 30_000);

  test("rewrite = consume + create: new out point, old cell dead, CKB freed", async () => {
    const { script: lock } = await signer.getRecommendedAddressObj();
    const tx = await buildRewriteData(signer, first, utf8(SHORTER));
    const hash = await signer.sendTransaction(tx);
    expect((await client.waitTransaction(hash, 0, 60_000))?.status).toBe("committed");

    expect(await client.getCellLive(first)).toBeUndefined();
    const raw = await rawLiveCell(DEVNET_RPC, hash, 0);
    expect(hexToUtf8(raw.data)).toBe(SHORTER);
    expect(raw.capacity).toBe(minCapacity(lock, utf8(SHORTER)));

    const freed = ckb(utf8(TEXT).length - utf8(SHORTER).length);
    console.log(
      `rewrite ${hash}: ${utf8(TEXT).length} -> ${utf8(SHORTER).length} bytes, ` +
        `${fmtCkb(freed)} returned as change`,
    );
    // the change output carries the freed capacity (minus the fee)
    const change = tx.outputs[tx.outputs.length - 1].capacity;
    expect(change).toBeGreaterThan(freed - ckb("0.001"));
  }, 90_000);
});
