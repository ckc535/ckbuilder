import { readFileSync } from "node:fs";
import { ccc } from "@ckb-ccc/core";
import scripts from "../../deployment/scripts.json";
import { buildClient, explorerTx } from "../../lib/network";
import { ckb } from "../../lib/transfer";

/**
 * Read-only check of my week 1 testnet deploy of hello-world.
 * No key needed; anyone can re-run this against the public chain.
 */

const entry = (scripts.testnet as Record<string, (typeof scripts.devnet)["hello-world.bc"]>)[
  "hello-world.bc"
];
const suite = entry ? describe : describe.skip;

suite("hello-world deployed on public testnet", () => {
  const client = buildClient("testnet");
  const outPoint = entry?.cellDeps[0].cellDep.outPoint;
  const bytecode = readFileSync("dist/hello-world.bc");

  test("deploy transaction is committed", async () => {
    const res = await client.getTransaction(outPoint!.txHash);
    expect(res?.status).toBe("committed");
    console.log(`deploy ${outPoint!.txHash} @ block ${res?.blockNumber}\n${explorerTx(outPoint!.txHash)}`);
  }, 30_000);

  test("code cell is live and holds my local bytecode", async () => {
    const cell = await client.getCellLive(outPoint!, true);
    expect(cell).toBeDefined();
    expect(cell!.outputData).toBe(ccc.hexFrom(bytecode));
    expect(ccc.hashCkb(cell!.outputData)).toBe(entry!.codeHash);
  }, 30_000);

  test("its capacity is exactly 61 CKB + 1 CKB per byte of code", async () => {
    const cell = await client.getCellLive(outPoint!, true);
    const expected = ckb(bytecode.length + 61);
    expect(cell!.cellOutput.capacity).toBe(expected);
    console.log(
      `${bytecode.length} bytes of code locked ${ccc.fixedPointToString(expected)} CKB`,
    );
  }, 30_000);
});
