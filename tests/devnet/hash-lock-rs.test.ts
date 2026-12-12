import { ccc } from "@ckb-ccc/core";
import { buildClient, buildSigner } from "../../lib/network";
import { ckb } from "../../lib/transfer";
import {
  buildLock,
  buildUnlock,
  hashLockCells,
  hashLockScript,
  Impl,
  secretHash,
} from "../../lib/hash-lock";

/**
 * Week 6: the Rust hash-lock on a real node, next to the JS one.
 * Needs both deployed on devnet:
 *   pnpm deploy:one hash-lock
 *   pnpm build:rust && pnpm deploy:one hash-lock-rs && pnpm deploy:one hash-lock-lean-rs
 *
 * Same secret, three locks (one per implementation): different scripts, so
 * different addresses, and the node reports the cycles of each unlock.
 */

const IMPLS = ["js", "rust", "lean"] as const;

describe("hash-lock JS vs Rust (devnet)", () => {
  const client = buildClient("devnet");
  const owner = buildSigner(client, "devnet");
  const secret = ccc.bytesFrom(`week 6 ${Date.now()}`, "utf8");
  const hash = secretHash(secret);
  let ownerLock: ccc.Script;
  const cycles: Partial<Record<Impl, bigint>> = {};

  const commit = async (tx: ccc.Transaction, signer?: ccc.Signer) => {
    const h = signer
      ? await signer.sendTransaction(tx)
      : await client.sendTransaction(tx);
    await client.waitTransaction(h, 0, 60_000);
    return h;
  };

  beforeAll(async () => {
    ownerLock = (await owner.getRecommendedAddressObj()).script;
  });

  test("the Rust lock is smaller on chain: args 32 bytes, cell 73 CKB", () => {
    const rs = hashLockScript("devnet", hash, "rust");
    const js = hashLockScript("devnet", hash, "js");
    const size = (lock: ccc.Script) =>
      ccc.CellOutput.from({ lock, capacity: 0n }).occupiedSize;
    console.log(
      `js   lock args ${ccc.bytesFrom(js.args).length} bytes -> cell ${size(js)} CKB\n` +
        `rust lock args ${ccc.bytesFrom(rs.args).length} bytes -> cell ${size(rs)} CKB`,
    );
    expect(size(rs)).toBe(8 + 32 + 1 + 32);
    expect(size(js)).toBe(8 + 32 + 1 + 67);
    expect(rs.eq(js)).toBe(false); // same secret, different lock, different address
    // a different binary is a different code_hash: lean is yet another address
    expect(hashLockScript("devnet", hash, "lean").eq(rs)).toBe(false);
  });

  test("lock 200 CKB under each implementation", async () => {
    for (const impl of IMPLS) {
      await commit(
        await buildLock(owner, "devnet", hash, [ckb(200)], impl),
        owner,
      );
      expect(await hashLockCells(client, "devnet", hash, impl)).toHaveLength(1);
    }
  }, 180_000);

  test.each(IMPLS)(
    "%s: wrong secret 12, no witness 11",
    async (impl) => {
      const [cell] = await hashLockCells(client, "devnet", hash, impl);
      const wrong = buildUnlock(
        "devnet",
        [cell],
        ccc.bytesFrom("week 5", "utf8"),
        ownerLock,
        impl,
      );
      await expect(client.sendTransaction(wrong)).rejects.toThrow(
        /Inputs\[0\]\.Lock.*error code 12\b/,
      );
      const none = buildUnlock("devnet", [cell], undefined, ownerLock, impl);
      await expect(client.sendTransaction(none)).rejects.toThrow(
        /error code 11\b/,
      );
    },
    60_000,
  );

  test.each(IMPLS)(
    "%s: right secret opens it",
    async (impl) => {
      const cells = await hashLockCells(client, "devnet", hash, impl);
      const tx = buildUnlock("devnet", cells, secret, ownerLock, impl);
      cycles[impl] = await client.sendTransactionDry(tx);
      const h = await commit(tx);
      console.log(
        `${impl.padEnd(4)} unlock ${h}\n     ${cycles[impl]!.toLocaleString("en-US")} cycles, ${tx.cellDeps.length} cell dep(s), fee ${ckb(200) - tx.outputs[0].capacity} shannons`,
      );
      expect(await hashLockCells(client, "devnet", hash, impl)).toHaveLength(0);
    },
    90_000,
  );

  test("Rust needs far fewer cycles than JS for the same unlock", () => {
    const ratio = (i: Impl) =>
      (Number(cycles.js!) / Number(cycles[i]!)).toFixed(0);
    console.log(`js / rust = ${ratio("rust")}x, js / lean = ${ratio("lean")}x`);
    expect(cycles.rust!).toBeLessThan(cycles.js!);
    expect(cycles.lean!).toBeLessThan(cycles.rust!);
  });
});
