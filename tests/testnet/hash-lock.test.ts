import { ccc } from "@ckb-ccc/core";
import scripts from "../../deployment/scripts.json";
import { buildClient, explorerTx } from "../../lib/network";
import { secretHash } from "../../lib/hash-lock";

/**
 * Week 5: audit my hash-lock on the public testnet. Read-only.
 *   TESTNET_HASHLOCK_LOCK_TX    from `pnpm hash-lock lock   --network testnet ...`
 *   TESTNET_HASHLOCK_UNLOCK_TX  from `pnpm hash-lock unlock --network testnet ...`
 */

const LOCK_TX = process.env.TESTNET_HASHLOCK_LOCK_TX;
const UNLOCK_TX = process.env.TESTNET_HASHLOCK_UNLOCK_TX;
const code = (scripts as Record<string, Record<string, { codeHash: string }>>)
  .testnet?.["hash-lock.bc"];
const suite = LOCK_TX && UNLOCK_TX && code ? describe : describe.skip;

suite("testnet hash-lock audit", () => {
  const client = buildClient("testnet");
  let lockTx: ccc.ClientTransactionResponse;
  let unlockTx: ccc.ClientTransactionResponse;

  beforeAll(async () => {
    lockTx = (await client.getTransaction(LOCK_TX!))!;
    unlockTx = (await client.getTransaction(UNLOCK_TX!))!;
    console.log(
      `lock   ${LOCK_TX} block ${lockTx.blockNumber}\n${explorerTx(LOCK_TX!)}`,
    );
    console.log(
      `unlock ${UNLOCK_TX} block ${unlockTx.blockNumber}\n${explorerTx(UNLOCK_TX!)}`,
    );
  }, 30_000);

  test("both are committed", () => {
    expect(lockTx.status).toBe("committed");
    expect(unlockTx.status).toBe("committed");
  });

  test("the lock tx has an output whose lock is ckb_js_vm running my hash-lock code", () => {
    const out = lockTx.transaction.outputs.find((o) =>
      o.lock.args.includes(code!.codeHash.slice(2)),
    );
    expect(out).toBeDefined();
    expect(ccc.bytesFrom(out!.lock.args).length).toBe(35 + 32);
  });

  test("the unlock tx spends that cell, and its witness hashes to the lock args", () => {
    const spent = unlockTx.transaction.inputs.map((i) => i.previousOutput);
    const lockIdx = lockTx.transaction.outputs.findIndex((o) =>
      o.lock.args.includes(code!.codeHash.slice(2)),
    );
    expect(
      spent.some((p) => p.txHash === LOCK_TX && Number(p.index) === lockIdx),
    ).toBe(true);

    const secret = ccc.WitnessArgs.fromBytes(
      unlockTx.transaction.witnesses[0],
    ).lock!;
    const args = lockTx.transaction.outputs[lockIdx].lock.args;
    console.log(
      `secret in witness #0: "${ccc.bytesTo(secret, "utf8")}" (public now)`,
    );
    expect(args.endsWith(secretHash(secret).slice(2))).toBe(true);
  });

  test("no signature anywhere: one witness, and it is the secret", () => {
    expect(unlockTx.transaction.witnesses).toHaveLength(1);
  });
});
