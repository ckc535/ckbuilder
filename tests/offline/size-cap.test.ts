import { readFileSync } from "node:fs";
import { hashTypeToBytes, hexFrom, Hex, Transaction } from "@ckb-ccc/core";
import {
  DEFAULT_SCRIPT_ALWAYS_SUCCESS,
  DEFAULT_SCRIPT_CKB_JS_VM,
  Resource,
  ScriptVerificationResult,
  Verifier,
} from "ckb-testtool";

/**
 * Week 3: why "the script runs once per group" matters.
 *
 * Two versions of the same rule, "a cell with this type holds at most CAP
 * bytes of data":
 *   size-cap-naive  checks only output #0 of its group
 *   size-cap        walks every output of its group
 * Both are run on the same transactions inside ckb-debugger.
 */

type Contract = "size-cap-naive" | "size-cap";

const bytes = (n: number): Hex => hexFrom(new Uint8Array(n).fill(0x61)); // "aaa..."

type Case = {
  /** data sizes of the outputs carrying the type script */
  outputs: number[];
  /** data sizes of inputs carrying the type script (cells being consumed) */
  inputs?: number[];
  /** cap passed in script args; omitted = contract default (16) */
  cap?: number;
};

async function run(contract: Contract, c: Case): Promise<ScriptVerificationResult> {
  const resource = Resource.default();
  const tx = Transaction.default();

  const lock = resource.deployCell(hexFrom(readFileSync(DEFAULT_SCRIPT_ALWAYS_SUCCESS)), tx, false);
  const jsVm = resource.deployCell(hexFrom(readFileSync(DEFAULT_SCRIPT_CKB_JS_VM)), tx, false);
  const code = resource.deployCell(hexFrom(readFileSync(`dist/${contract}.bc`)), tx, false);

  // ckb_js_vm args = 2 flag bytes | code_hash (32) | hash_type (1) | script args
  jsVm.args = hexFrom(
    "0x0000" +
      code.codeHash.slice(2) +
      hexFrom(hashTypeToBytes(code.hashType)).slice(2) +
      (c.cap === undefined ? "" : c.cap.toString(16).padStart(2, "0")),
  );

  // always one plain input so the tx is valid even without typed inputs
  tx.inputs.push(Resource.createCellInput(resource.mockCell(lock, undefined, "0x")));
  for (const n of c.inputs ?? []) {
    tx.inputs.push(Resource.createCellInput(resource.mockCell(lock, jsVm, bytes(n))));
  }
  for (const n of c.outputs) {
    tx.outputs.push(Resource.createCellOutput(lock, jsVm));
    tx.outputsData.push(bytes(n));
  }

  const verifier = Verifier.from(resource, tx);
  verifier.setWasmDebuggerEnabled(true);
  const r = (await verifier.verify()).find((x) => x.groupType === "type");
  if (!r) throw new Error("type group did not run");
  return r;
}

const verdict = (r: ScriptVerificationResult) =>
  r.scriptErrorCode === 0 ? "ACCEPT" : `REJECT(${r.scriptErrorCode})`;

describe("size-cap: one group, many cells", () => {
  // [name, case, expected naive, expected fixed]
  const table: [string, Case, string, string][] = [
    ["one 10-byte cell", { outputs: [10] }, "ACCEPT", "ACCEPT"],
    ["one 20-byte cell", { outputs: [20] }, "REJECT", "REJECT"],
    ["[200, 10]: big cell first", { outputs: [200, 10] }, "REJECT", "REJECT"],
    ["[10, 200]: big cell second", { outputs: [10, 200] }, "ACCEPT", "REJECT"],
    ["[10, 10, 10, 200]", { outputs: [10, 10, 10, 200] }, "ACCEPT", "REJECT"],
    ["cap=4 from args, one 5-byte cell", { outputs: [5], cap: 4 }, "REJECT", "REJECT"],
    ["burn: typed input, no typed output", { outputs: [], inputs: [10] }, "REJECT", "ACCEPT"],
  ];

  test.each(table)("%s", async (name, c, naive, fixed) => {
    const a = await run("size-cap-naive", c);
    const b = await run("size-cap", c);
    console.log(
      `${name.padEnd(34)} naive ${verdict(a).padEnd(12)} fixed ${verdict(b).padEnd(12)}` +
        ` cycles ${a.stdoutCycles} / ${b.stdoutCycles}`,
    );
    expect(verdict(a).startsWith(naive)).toBe(true);
    expect(verdict(b).startsWith(fixed)).toBe(true);
  });

  test("the fixed version reports WHICH cell broke the rule (10 + index)", async () => {
    expect((await run("size-cap", { outputs: [10, 10, 200] })).scriptErrorCode).toBe(12);
  });
});
