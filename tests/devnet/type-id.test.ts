import fs from "node:fs";
import { ccc } from "@ckb-ccc/core";
import { buildClient, buildHolderSigner, buildSigner } from "../../lib/network";
import { FEE_RATE } from "../../lib/transfer";
import {
  buildIssue,
  buildTokenSend,
  decodeAmount,
  encodeAmount,
  TokenScript,
  U128_MAX,
} from "../../lib/xudt";
import {
  buildTypeIdDelete,
  buildTypeIdDeploy,
  buildTypeIdUpgrade,
  findCodeCell,
  tokenByData,
  tokenByTypeId,
  TYPE_ID_CODE_HASH,
} from "../../lib/type-id";

/**
 * Week 8: Type ID (Script course, Class 6) on devnet.
 *
 *   v1 = dist/simple-udt-v1-rs: my week-7 token with the overflow bug
 *   v2 = dist/simple-udt-rs:    the fixed one (checked add)
 *
 * The owner deploys v1 with Type ID and issues two tokens to the holder:
 *   T: hash_type type,  code_hash = hash of the Type ID script
 *   D: hash_type data2, code_hash = hash of the v1 bytes (a plain copy of v1)
 * Then the holder tries the 12b attack (outputs MAX + (n+1) wrap to n), the
 * owner upgrades the code cell to v2, and the holder tries again.
 *
 * Every "attack" or "rejected" step is a dry run: nothing is committed.
 * Each run deploys a new Type ID, so the test can be run again.
 */

const V1 = fs.readFileSync("dist/simple-udt-v1-rs");
const V2 = fs.readFileSync("dist/simple-udt-rs");
const SUPPLY = 1_000n;

const client = buildClient("devnet");
const owner = buildSigner(client, "devnet");
const holder = buildHolderSigner(client);
const rows: string[] = [];

/** dry run, signed by `by`: "ACCEPTED n cycles" or "REJECTED <where> code <n>" */
async function dry(tx: ccc.Transaction, by: ccc.Signer = holder) {
  try {
    const cycles = await client.sendTransactionDry(
      await by.signTransaction(tx),
    );
    return `ACCEPTED ${cycles} cycles`;
  } catch (e) {
    const m = (e as Error).message;
    const where = m.match(/(Inputs|Outputs)\[\d+\]\.(Type|Lock)/)?.[0];
    const code = m.match(/error code (-?\d+)/)?.[1];
    if (where && code) return `REJECTED ${where} code ${code}`;
    return `REJECTED ${m.replace(/\s+/g, " ").slice(0, 90)}`;
  }
}
const record = (name: string, verdict: string) => {
  rows.push(`${name.padEnd(44)} ${verdict}`);
  console.log(`${name} -> ${verdict}`);
};
const commit = async (tx: ccc.Transaction, by: ccc.Signer = owner) => {
  const hash = await by.sendTransaction(tx);
  const res = await client.waitTransaction(hash, 0, 60_000);
  expect(res?.status).toBe("committed");
  return { hash, block: res!.blockNumber };
};

/**
 * The 12b attack: spend all of the holder's cells of `token` (n tokens),
 * create MAX and n+1. With a wrapping add the outputs sum to n <= n.
 */
async function buildAttack(token: TokenScript) {
  const { script: me } = await holder.getRecommendedAddressObj();
  const tx = ccc.Transaction.from({});
  let n = 0n;
  for await (const c of client.findCellsByLock(me, token.type, true)) {
    if (!c.cellOutput.type?.eq(token.type)) continue;
    tx.inputs.push(ccc.CellInput.from({ previousOutput: c.outPoint }));
    n += decodeAmount(c.outputData);
  }
  tx.addOutput({ lock: me, type: token.type }, encodeAmount(U128_MAX));
  tx.addOutput({ lock: me, type: token.type }, encodeAmount(n + 1n));
  tx.addCellDeps(...token.cellDeps);
  await tx.completeInputsByCapacity(holder);
  await tx.completeFeeBy(holder, FEE_RATE);
  return tx;
}

describe("Type ID on devnet: deploy v1, upgrade to v2", () => {
  let ownerLock: ccc.Script;
  let holderLock: ccc.Script;
  let codeType: ccc.Script; // the Type ID script of the code cell
  let firstCode: ccc.OutPoint;
  let plainV1: ccc.OutPoint;
  let T: TokenScript; // hash_type type, through the Type ID
  let D: TokenScript; // hash_type data2, the v1 bytes

  beforeAll(async () => {
    ownerLock = (await owner.getRecommendedAddressObj()).script;
    holderLock = (await holder.getRecommendedAddressObj()).script;
    console.log(
      `v1 ${V1.length} bytes ${ccc.hashCkb(V1)}\nv2 ${V2.length} bytes ${ccc.hashCkb(V2)}`,
    );
  });

  test("1 deploy v1 with Type ID: args = hash(first input, output 0)", async () => {
    const { tx, type } = await buildTypeIdDeploy(owner, V1);
    expect(type.codeHash).toBe(TYPE_ID_CODE_HASH);
    expect(type.hashType).toBe("type");
    expect(type.args).toBe(ccc.hashTypeId(tx.inputs[0], 0));
    const { hash, block } = await commit(tx);
    codeType = type;
    firstCode = ccc.OutPoint.from({ txHash: hash, index: 0 });
    record("1 deploy v1 (Type ID)", `committed ${hash} @ block ${block}`);
    console.log(
      `Type ID args ${type.args}\ncode_hash for users (hash_type type): ${type.hash()}`,
    );
    const cell = await findCodeCell(client, codeType);
    expect(cell.outPoint.eq(firstCode)).toBe(true);
    expect(ccc.hashCkb(cell.outputData)).toBe(ccc.hashCkb(V1));
  }, 90_000);

  test("2 a second cell with the same Type ID, from nothing: rejected", async () => {
    // a copy of the code cell's type, without spending the code cell
    const tx = ccc.Transaction.from({
      outputs: [{ lock: holderLock, type: codeType }],
      outputsData: ["0x"],
    });
    await tx.completeInputsByCapacity(holder);
    await tx.completeFeeBy(holder, FEE_RATE);
    const v = await dry(tx);
    record("2 forge the Type ID (no input)", v);
    expect(v).toMatch(/^REJECTED Outputs\[0\]\.Type/);
  }, 30_000);

  test("3 deploy a plain copy of v1 (no type) for the data2 token", async () => {
    const tx = ccc.Transaction.from({
      outputs: [{ lock: ownerLock }],
      outputsData: [ccc.hexFrom(V1)],
    });
    await tx.completeInputsByCapacity(owner);
    await tx.completeFeeBy(owner, FEE_RATE);
    const { hash, block } = await commit(tx);
    plainV1 = ccc.OutPoint.from({ txHash: hash, index: 0 });
    record(
      "3 plain copy of v1 (data2 target)",
      `committed ${hash} @ block ${block}`,
    );
  }, 90_000);

  test("4 owner issues 1,000 T and 1,000 D to the holder", async () => {
    T = await tokenByTypeId(client, codeType, ownerLock);
    D = tokenByData(V1, plainV1, ownerLock);
    expect(T.type.codeHash).toBe(codeType.hash());
    expect(D.type.codeHash).toBe(ccc.hashCkb(V1));
    for (const [name, token] of [
      ["T", T],
      ["D", D],
    ] as const) {
      const { hash } = await commit(
        await buildIssue(owner, holderLock, SUPPLY, token),
      );
      record(`4 issue ${name}`, `committed ${hash}`);
    }
  }, 120_000);

  test("5 BEFORE the upgrade: the 12b attack works on T and on D", async () => {
    const t = await dry(await buildAttack(T));
    const d = await dry(await buildAttack(D));
    record("5 attack T (type -> v1)", t);
    record("5 attack D (data2 = v1)", d);
    expect(t).toMatch(/^ACCEPTED/);
    expect(d).toMatch(/^ACCEPTED/);
  }, 60_000);

  test("6 the holder tries to upgrade the code: rejected by the lock", async () => {
    const tx = await buildTypeIdUpgrade(holder, codeType, V2);
    const v = await dry(tx, holder);
    record("6 holder upgrades the code", v);
    expect(v).toMatch(/^REJECTED Inputs\[0\]\.Lock/);
  }, 30_000);

  test("7 upgrading into TWO cells with the same Type ID: rejected", async () => {
    const tx = await buildTypeIdUpgrade(owner, codeType, V2, 2);
    const v = await dry(tx, owner);
    record("7 upgrade into 2 cells", v);
    expect(v).toMatch(
      /^REJECTED Outputs\[\d\]\.Type|^REJECTED Inputs\[0\]\.Type/,
    );
  }, 30_000);

  test("8 owner upgrades the code to v2: same type script, new cell", async () => {
    const tx = await buildTypeIdUpgrade(owner, codeType, V2);
    const { hash, block } = await commit(tx);
    record("8 upgrade to v2", `committed ${hash} @ block ${block}`);

    const cell = await findCodeCell(client, codeType);
    expect(cell.cellOutput.type?.eq(codeType)).toBe(true);
    expect(cell.outPoint.eq(firstCode)).toBe(false);
    expect(ccc.hashCkb(cell.outputData)).toBe(ccc.hashCkb(V2));
    expect(await client.getCellLive(firstCode)).toBeUndefined();
    // T did not change at all: same code_hash, same args
    const T2 = await tokenByTypeId(client, codeType, ownerLock);
    expect(T2.type.eq(T.type)).toBe(true);
    expect(ccc.OutPoint.from(T2.cellDeps[0].outPoint).eq(cell.outPoint)).toBe(
      true,
    );
  }, 90_000);

  test("9 AFTER: attack T with the OLD cell dep: the dep is gone", async () => {
    const v = await dry(await buildAttack(T));
    record("9 attack T, old cell dep", v);
    expect(v).toMatch(/^REJECTED/);
  }, 30_000);

  test("10 AFTER: attack T with the new cell dep: rejected by v2 (22)", async () => {
    T = await tokenByTypeId(client, codeType, ownerLock);
    const v = await dry(await buildAttack(T));
    record("10 attack T (type -> v2)", v);
    expect(v).toMatch(/^REJECTED (Inputs|Outputs)\[\d+\]\.Type code 22$/);
  }, 30_000);

  test("11 AFTER: attack D still works: data2 still runs v1", async () => {
    const v = await dry(await buildAttack(D));
    record("11 attack D (data2 = v1)", v);
    expect(v).toMatch(/^ACCEPTED/);
  }, 30_000);

  test("12 AFTER: the holder's old T cells still move under v2", async () => {
    const tx = await buildTokenSend(
      holder,
      T.type,
      [[ownerLock, 10n]],
      0n,
      [],
      T.cellDeps,
    );
    const v = await dry(tx);
    record("12 holder sends 10 T", v);
    expect(v).toMatch(/^ACCEPTED/);
  }, 30_000);

  test("13 deleting the code cell is allowed (dry run only)", async () => {
    const v = await dry(await buildTypeIdDelete(owner, codeType), owner);
    record("13 owner deletes the code cell", v);
    expect(v).toMatch(/^ACCEPTED/);
  }, 30_000);

  afterAll(() => console.log(rows.join("\n")));
});
