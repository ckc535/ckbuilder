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
 * Week 2: run dist/hello-world.bc inside ckb-debugger and look at what the
 * *script* returned, not only whether the debugger process exited cleanly.
 *
 * Layout used in every case:
 *   input  #0  lock=always_success  type=ckb_js_vm(hello-world)
 *   output #0  lock=always_success  type=ckb_js_vm(hello-world)
 * A type script runs for inputs AND outputs, so hello-world executes once
 * for the whole type group.
 */

const BYTECODE = readFileSync("dist/hello-world.bc");
const ZERO_HASH: Hex = `0x${"00".repeat(32)}`;

type Variant = {
  /** include the cell that stores hello-world.bc as a cell dep */
  bytecodeDep: boolean;
  /** what ckb_js_vm.args points at: the real bytecode, a bogus hash, or truncated */
  target: "real" | "wrong-hash" | "truncated";
};

async function runHelloWorld(v: Variant): Promise<ScriptVerificationResult[]> {
  const resource = Resource.default();
  const tx = Transaction.default();

  const alwaysSuccess = resource.deployCell(
    hexFrom(readFileSync(DEFAULT_SCRIPT_ALWAYS_SUCCESS)),
    tx,
    false,
  );
  const jsVm = resource.deployCell(
    hexFrom(readFileSync(DEFAULT_SCRIPT_CKB_JS_VM)),
    tx,
    false,
  );

  // deployCell both mocks the cell and pushes it into tx.cellDeps.
  // To simulate "forgot the cell dep" we deploy, then pop it back out.
  const code = resource.deployCell(hexFrom(BYTECODE), tx, false);
  if (!v.bytecodeDep) tx.cellDeps.pop();

  // ckb_js_vm args = 2 flag bytes | code_hash (32) | hash_type (1) | script args
  const codeHash = v.target === "wrong-hash" ? ZERO_HASH : code.codeHash;
  const full =
    "0x0000" +
    codeHash.slice(2) +
    hexFrom(hashTypeToBytes(code.hashType)).slice(2);
  jsVm.args = hexFrom(v.target === "truncated" ? full.slice(0, 2 + 2 * 10) : full);

  const input = resource.mockCell(alwaysSuccess, jsVm, "0x");
  tx.inputs.push(Resource.createCellInput(input));
  tx.outputs.push(Resource.createCellOutput(alwaysSuccess, jsVm));
  tx.outputsData.push("0x");

  const verifier = Verifier.from(resource, tx);
  verifier.setWasmDebuggerEnabled(true);
  return verifier.verify();
}

const typeGroup = (results: ScriptVerificationResult[]) => {
  const r = results.find((x) => x.groupType === "type");
  if (!r) throw new Error("no type script group was executed");
  return r;
};

describe("hello-world in a mock context", () => {
  test("happy path: script returns 0 and prints its log", async () => {
    const results = await runHelloWorld({ bytecodeDep: true, target: "real" });
    const r = typeGroup(results);

    expect(r.scriptErrorCode).toBe(0);
    expect(r.stdout).toContain("hello-world script loaded");
    // lock group (always_success) must pass too
    expect(results.every((x) => x.scriptErrorCode === 0)).toBe(true);
    console.log(`type group ok, cycles=${r.stdoutCycles}`);
  });

  // Each of these must FAIL. A test that only awaited verifySuccess() and
  // expected a rejection would also "pass" if the debugger itself crashed,
  // so we assert on the script's own return code instead.
  test.each<[string, Variant]>([
    ["bytecode cell dep missing", { bytecodeDep: false, target: "real" }],
    ["code_hash points at nothing", { bytecodeDep: true, target: "wrong-hash" }],
    ["ckb_js_vm args truncated", { bytecodeDep: true, target: "truncated" }],
  ])("rejects when %s", async (name, variant) => {
    const r = typeGroup(await runHelloWorld(variant));

    expect(r.scriptErrorCode).not.toBe(0);
    expect(r.stdout).not.toContain("hello-world script loaded");
    console.log(`${name}: script returned ${r.scriptErrorCode}`);
  });
});
