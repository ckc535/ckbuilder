/**
 * Talk to a CKB node with plain JSON-RPC, no SDK in between.
 * Used to double-check what CCC tells me: if the SDK and the raw node
 * answer agree, the number really is on chain.
 */

export type RawLiveCell = {
  status: string;
  capacity: bigint;
  /** hex string of the cell's data, "0x" when empty */
  data: string;
  /** blake2b hash of the data as reported by the node */
  dataHash: string | null;
};

let nextId = 1;

export async function rawRpc<T = unknown>(
  url: string,
  method: string,
  params: unknown[],
): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
  });
  const body = (await res.json()) as { result?: T; error?: { message: string } };
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result as T;
}

/** `get_live_cell(out_point, with_data = true)` */
export async function rawLiveCell(
  url: string,
  txHash: string,
  index: number,
): Promise<RawLiveCell> {
  type R = {
    status: string;
    cell: null | {
      output: { capacity: string };
      data: null | { content: string; hash: string };
    };
  };
  const r = await rawRpc<R>(url, "get_live_cell", [
    { tx_hash: txHash, index: `0x${index.toString(16)}` },
    true,
  ]);
  return {
    status: r.status,
    capacity: r.cell ? BigInt(r.cell.output.capacity) : 0n,
    data: r.cell?.data?.content ?? "0x",
    dataHash: r.cell?.data?.hash ?? null,
  };
}

export const hexToUtf8 = (hex: string): string =>
  Buffer.from(hex.replace(/^0x/, ""), "hex").toString("utf8");
