import { readFileSync } from "node:fs";
import { ccc, hashTypeToBytes, hexFrom, Hex, Transaction } from "@ckb-ccc/core";
import {
  DEFAULT_SCRIPT_ALWAYS_SUCCESS,
  DEFAULT_SCRIPT_CKB_JS_VM,
  Resource,
  ScriptVerificationResult,
  Verifier,
} from "ckb-testtool";

/**
 * Week 5: Build a Simple Lock. contracts/hash-lock run inside ckb-debugger.
 *
 * A lock runs when its cell is SPENT, so every case puts hash-lock cells in
 * the inputs and looks at the "lock" group results.
 */

const utf8 = (s: string) => ccc.bytesFrom(s, "utf8");
const SECRET = utf8("open sesame");
const witness = (secret?: Uint8Array): Hex =>
  hexFrom(
    ccc.WitnessArgs.from({
      lock: secret ? hexFrom(secret) : undefined,
    }).toBytes(),
  );

type Case = {
  /** hash of the secret each hash-lock input is locked with ("" = a plain input) */
  inputs: (Uint8Array | "")[];
  witnesses: (Hex | undefined)[];
  /** override the 32-byte hash in args, e.g. to make it too short */
  rawArgsHash?: Hex;
  outputs?: number;
};

async function run(c: Case) {
  const resource = Resource.default();
  const tx = Transaction.default();

  const plain = resource.deployCell(
    hexFrom(readFileSync(DEFAULT_SCRIPT_ALWAYS_SUCCESS)),
    tx,
    false,
  );
  const jsVm = resource.deployCell(
    hexFrom(readFileSync(DEFAULT_SCRIPT_CKB_JS_VM)),
    tx,
    false,
  );
  const code = resource.deployCell(
    hexFrom(readFileSync("dist/hash-lock.bc")),
    tx,
    false,
  );

  const hashLock = (secret: Uint8Array) => {
    const s = jsVm.clone();
    s.args = hexFrom(
      "0x0000" +
        code.codeHash.slice(2) +
        hexFrom(hashTypeToBytes(code.hashType)).slice(2) +
        (c.rawArgsHash ?? ccc.hashCkb(secret)).slice(2),
    );
    return s;
  };

  for (const s of c.inputs) {
    const lock = s === "" ? plain : hashLock(s);
    tx.inputs.push(
      Resource.createCellInput(resource.mockCell(lock, undefined, "0x")),
    );
  }
  for (let i = 0; i < (c.outputs ?? 1); i++) {
    tx.outputs.push(Resource.createCellOutput(plain));
    tx.outputsData.push("0x");
  }
  tx.witnesses = c.witnesses.map((w) => w ?? "0x");

  const verifier = Verifier.from(resource, tx);
  // each lock group is reported by the input index of its first cell
  const results = (await verifier.verify()).filter(
    (r) => r.groupType === "lock" && c.inputs[r.index] !== "",
  );
  return results;
}

const code = (r: ScriptVerificationResult[]) => r.map((x) => x.scriptErrorCode);

describe("hash-lock", () => {
  test("bytecode is small: only bindings, no @ckb-js-std/core", () => {
    const size = readFileSync("dist/hash-lock.bc").length;
    console.log(
      `dist/hash-lock.bc: ${size} bytes = ${size} CKB of code cell data`,
    );
    expect(size).toBeLessThan(4000);
  });

  test.each<[string, Case, number[]]>([
    [
      "right secret: opens",
      { inputs: [SECRET], witnesses: [witness(SECRET)] },
      [0],
    ],
    [
      "wrong secret: 12",
      { inputs: [SECRET], witnesses: [witness(utf8("open sesam"))] },
      [12],
    ],
    ["no witness at all: 11", { inputs: [SECRET], witnesses: [] }, [11]],
    [
      "WitnessArgs with an empty lock field: 11",
      { inputs: [SECRET], witnesses: [witness()] },
      [11],
    ],
    [
      "args too short: 10",
      { inputs: [SECRET], witnesses: [witness(SECRET)], rawArgsHash: "0x1234" },
      [10],
    ],
    [
      "3 inputs, same lock, ONE witness: one group, runs once, opens all",
      { inputs: [SECRET, SECRET, SECRET], witnesses: [witness(SECRET)] },
      [0],
    ],
    [
      "my cell is input #1: its witness must be at #1 too",
      { inputs: ["", SECRET], witnesses: ["0x", witness(SECRET)] },
      [0],
    ],
    [
      "my cell is input #1, secret put at witness #0: 11",
      { inputs: ["", SECRET], witnesses: [witness(SECRET)] },
      [11],
    ],
    [
      "two secrets = two locks = two groups, each needs its own witness",
      {
        inputs: [SECRET, utf8("second")],
        witnesses: [witness(SECRET), witness(utf8("second"))],
      },
      [0, 0],
    ],
  ])("%s", async (_name, c, expected) => {
    const r = await run(c);
    console.log(
      `${_name.padEnd(68)} -> ${code(r).join(", ")}  cycles ${r.map((x) => x.stdoutCycles).join(", ")}`,
    );
    expect(code(r)).toEqual(expected);
  });

  test("the secret is not tied to the outputs: any outputs, same witness, still opens", async () => {
    // Nothing in the lock looks at outputs or signs the tx. Whoever sees the
    // witness can rebuild the tx with outputs of their own choosing.
    for (const outputs of [1, 3, 7]) {
      expect(
        code(
          await run({
            inputs: [SECRET],
            witnesses: [witness(SECRET)],
            outputs,
          }),
        ),
      ).toEqual([0]);
    }
  });
});
