import { ccc, hashTypeToBytes, hexFrom } from "@ckb-ccc/core";
import scripts from "../../deployment/scripts.json";
import systemScripts from "../../deployment/system-scripts.json";
import { buildClient, buildSigner } from "../../lib/network";

/**
 * Week 2: call the hello-world bytecode deployed on devnet (`pnpm deploy:build`).
 * Needs `offckb node` running and PRIVATE_KEY in .env.
 *
 * The cell we create carries ckb_js_vm(hello-world) as its TYPE script.
 * A lock script only runs when a cell is spent, so putting it on the lock
 * of a new output would never execute it.
 */

const jsVm = systemScripts.devnet.ckb_js_vm!.script;
const hello = scripts.devnet["hello-world.bc"];

const helloType = (codeHash: string = hello.codeHash) => ({
  codeHash: jsVm.codeHash,
  hashType: jsVm.hashType,
  args: hexFrom(
    "0x0000" +
      codeHash.slice(2) +
      hexFrom(hashTypeToBytes(hello.hashType)).slice(2),
  ),
});

describe("hello-world on devnet", () => {
  const client = buildClient("devnet");
  const signer = buildSigner(client, "devnet");

  async function draft(opts: { withBytecodeDep: boolean; codeHash?: string }) {
    const { script: me } = await signer.getRecommendedAddressObj();
    const tx = ccc.Transaction.from({
      outputs: [{ lock: me, type: helloType(opts.codeHash) }],
      cellDeps: [
        ...jsVm.cellDeps.map((c) => c.cellDep),
        ...(opts.withBytecodeDep ? hello.cellDeps.map((c) => c.cellDep) : []),
      ],
    });
    await tx.completeInputsByCapacity(signer);
    await tx.completeFeeBy(signer, 1000);
    return tx;
  }

  test("deployed code cell is live and hashes to codeHash", async () => {
    const dep = hello.cellDeps[0].cellDep.outPoint;
    const cell = await client.getCellLive(dep, true);
    expect(cell).toBeDefined();
    // data2: code_hash is the blake2b hash of the cell's data
    expect(ccc.hashCkb(cell!.outputData)).toBe(hello.codeHash);
  });

  test("node commits a tx that runs hello-world", async () => {
    const tx = await draft({ withBytecodeDep: true });
    const hash = await signer.sendTransaction(tx);
    const res = await client.waitTransaction(hash, 0, 60_000);

    expect(res?.status).toBe("committed");
    console.log(`invoke tx ${hash} committed at block ${res?.blockNumber}`);
  }, 90_000);

  test.each([
    ["bytecode cell dep is dropped", { withBytecodeDep: false }],
    ["code_hash is wrong", { withBytecodeDep: true, codeHash: `0x${"11".repeat(32)}` }],
  ])("node rejects when %s", async (name, opts) => {
    const tx = await draft(opts);
    // Dry run: full verification on the node, nothing enters the mempool.
    const err = await signer
      .signTransaction(tx)
      .then((signed) => client.sendTransactionDry(signed))
      .then(
        () => undefined,
        (e: unknown) => e,
      );

    expect(err).toBeDefined();
    const msg = String((err as Error).message ?? err);
    expect(msg).toMatch(/Outputs\[0\]\.Type/);
    console.log(`${name}: ${msg.split("\n")[0].slice(0, 160)}`);
  });
});
