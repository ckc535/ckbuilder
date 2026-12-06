import { ccc } from "@ckb-ccc/core";
import { buildClient, buildHolderSigner, buildSigner } from "../../lib/network";
import { ckb } from "../../lib/transfer";
import {
  buildLock,
  buildUnlock,
  hashLockCells,
  hashLockScript,
  secretFromTx,
  secretHash,
} from "../../lib/hash-lock";

/**
 * Week 5: my own lock on a real node. Needs hash-lock deployed on devnet
 * (`pnpm deploy:one hash-lock`).
 *
 * Each run uses a fresh secret, so the cells of earlier runs never get in
 * the way.
 */

describe("hash-lock (devnet)", () => {
  const client = buildClient("devnet");
  const owner = buildSigner(client, "devnet");
  const stranger = buildHolderSigner(client); // account #1 plays the stranger
  const secret = ccc.bytesFrom(`open sesame ${Date.now()}`, "utf8");
  const hash = secretHash(secret);
  let ownerLock: ccc.Script;
  let strangerLock: ccc.Script;

  // unlocks need no signature, so they go straight to the client;
  // the lock tx spends the owner's secp256k1 cells and must be signed
  const commit = async (tx: ccc.Transaction, signer?: ccc.Signer) => {
    const h = signer
      ? await signer.sendTransaction(tx)
      : await client.sendTransaction(tx);
    await client.waitTransaction(h, 0, 60_000);
    return h;
  };

  beforeAll(async () => {
    ownerLock = (await owner.getRecommendedAddressObj()).script;
    strangerLock = (await stranger.getRecommendedAddressObj()).script;
  });

  test("a hash-lock cell needs 108 CKB, not 61: the lock script is bigger", () => {
    const lock = hashLockScript("devnet", hash);
    const size = ccc.CellOutput.from({ lock, capacity: 0n }).occupiedSize;
    console.log(
      `lock args ${ccc.bytesFrom(lock.args).length} bytes -> cell ${size} bytes`,
    );
    expect(size).toBe(8 + 32 + 1 + 67);
  });

  test("lock 3 cells: 200, 200 and 300 CKB", async () => {
    await commit(
      await buildLock(owner, "devnet", hash, [ckb(200), ckb(200), ckb(300)]),
      owner,
    );
    const cells = await hashLockCells(client, "devnet", hash);
    expect(cells.map((c) => c.cellOutput.capacity).sort()).toEqual(
      [ckb(200), ckb(200), ckb(300)].sort(),
    );
  }, 90_000);

  test("wrong secret: rejected with 12 at Inputs[0].Lock", async () => {
    const [cell] = await hashLockCells(client, "devnet", hash);
    const tx = buildUnlock(
      "devnet",
      [cell],
      ccc.bytesFrom("open sesam", "utf8"),
      ownerLock,
    );
    await expect(client.sendTransaction(tx)).rejects.toThrow(
      /Inputs\[0\]\.Lock.*error code 12\b/,
    );
  }, 60_000);

  test("no witness: rejected with 11", async () => {
    const [cell] = await hashLockCells(client, "devnet", hash);
    const tx = buildUnlock("devnet", [cell], undefined, ownerLock);
    await expect(client.sendTransaction(tx)).rejects.toThrow(/error code 11\b/);
  }, 60_000);

  let openTx: ccc.Hex;
  test("right secret: two 200 CKB cells open with ONE witness (one group)", async () => {
    const cells = (await hashLockCells(client, "devnet", hash)).filter(
      (c) => c.cellOutput.capacity === ckb(200),
    );
    const tx = buildUnlock("devnet", cells, secret, ownerLock);
    expect(tx.inputs.length).toBe(2);
    expect(tx.witnesses.length).toBe(1);
    const before = await client.getBalance([ownerLock]);
    openTx = await commit(tx);
    const got = (await client.getBalance([ownerLock])) - before;
    console.log(
      `opened 400 CKB, owner got ${ccc.fixedPointToString(got)} (fee ${ckb(400) - got} shannons, no signature)`,
    );
    expect(got).toBe(tx.outputs[0].capacity);
  }, 90_000);

  test("the stranger reads the secret from the chain and takes the 300 CKB cell", async () => {
    // Nothing secret about it any more: it sits in the witness of openTx.
    const leaked = await secretFromTx(client, openTx);
    expect(leaked).toBe(ccc.hexFrom(secret));
    console.log(
      `secret read from ${openTx}: "${ccc.bytesTo(leaked!, "utf8")}"`,
    );

    const [last] = await hashLockCells(client, "devnet", hash);
    const before = await client.getBalance([strangerLock]);
    await commit(buildUnlock("devnet", [last], leaked!, strangerLock));
    const got = (await client.getBalance([strangerLock])) - before;
    console.log(`stranger took ${ccc.fixedPointToString(got)} CKB`);
    expect(got).toBeGreaterThan(ckb(299));
    expect(await hashLockCells(client, "devnet", hash)).toHaveLength(0);
  }, 90_000);
});
