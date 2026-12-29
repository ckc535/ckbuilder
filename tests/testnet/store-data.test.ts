import { ccc } from "@ckb-ccc/core";
import { buildClient, explorerTx, TESTNET_RPC } from "../../lib/network";
import { minCapacity } from "../../lib/cell-data";
import { hexToUtf8, rawLiveCell } from "../../lib/raw-rpc";

/**
 * Week 3: audit my "Store Data on Cell" write on the public testnet.
 * Read-only. Set TESTNET_STORE_DATA_TX to the hash printed by
 * `pnpm store-data --network testnet --text "..."`.
 */

const TX = process.env.TESTNET_STORE_DATA_TX;
const suite = TX ? describe : describe.skip;

suite("testnet store-data audit", () => {
  const client = buildClient("testnet");
  let res: ccc.ClientTransactionResponse;

  beforeAll(async () => {
    const r = await client.getTransaction(TX!);
    if (!r) throw new Error(`tx ${TX} not found on testnet`);
    res = r;
    console.log(`${TX}\nblock ${res.blockNumber}\n${explorerTx(TX!)}`);
  }, 30_000);

  test("is committed", () => {
    expect(res.status).toBe("committed");
  });

  test("output #0 carries data, and its capacity is exactly 61 + data bytes", () => {
    const out = res.transaction.outputs[0];
    const data = res.transaction.outputsData[0];
    const bytes = ccc.bytesFrom(data).length;
    console.log(`data ${bytes} bytes: "${hexToUtf8(data)}"`);
    expect(bytes).toBeGreaterThan(0);
    expect(out.occupiedSize).toBe(61);
    expect(out.capacity).toBe(minCapacity(out.lock, data));
  });

  test("raw get_live_cell returns the same bytes (unless I spent it since)", async () => {
    const raw = await rawLiveCell(TESTNET_RPC, TX!, 0);
    console.log(`get_live_cell status: ${raw.status}`);
    if (raw.status === "live") {
      expect(raw.data).toBe(res.transaction.outputsData[0]);
      expect(raw.dataHash).toBe(ccc.hashCkb(raw.data));
    } else {
      // week 8: a spent cell comes back as "unknown", not "dead": the node
      // does not keep spent cells in its live-cell table
      expect(["dead", "unknown"]).toContain(raw.status);
    }
  }, 30_000);
});
