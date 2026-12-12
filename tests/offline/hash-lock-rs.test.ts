import { readFileSync, statSync } from "node:fs";
import {
  ccc,
  hashTypeToBytes,
  hexFrom,
  Hex,
  Script,
  Transaction,
} from "@ckb-ccc/core";
import {
  DEFAULT_SCRIPT_ALWAYS_SUCCESS,
  DEFAULT_SCRIPT_CKB_JS_VM,
  Resource,
  Verifier,
} from "ckb-testtool";

/**
 * Week 6: the week 5 hash-lock rewritten in Rust.
 *
 * Every case runs three times, on the SAME transaction shape:
 *   js   = ckb_js_vm + dist/hash-lock.bc, args = 35-byte prefix + hash
 *   rust = dist/hash-lock-rs       (rust/contracts/hash-lock), args = hash
 *   lean = dist/hash-lock-lean-rs  (rust/contracts/hash-lock-lean), args = hash
 * All must give the same exit code; the cycles are printed side by side.
 */

const utf8 = (s: string) => ccc.bytesFrom(s, "utf8");
const SECRET = utf8("open sesame");
const witness = (secret?: Uint8Array): Hex =>
  hexFrom(
    ccc.WitnessArgs.from({
      lock: secret ? hexFrom(secret) : undefined,
    }).toBytes(),
  );

type Impl = "js" | "rust" | "lean";
const IMPLS: Impl[] = ["js", "rust", "lean"];
const BIN = { rust: "dist/hash-lock-rs", lean: "dist/hash-lock-lean-rs" };
type Case = {
  inputs: (Uint8Array | "")[];
  witnesses: (Hex | undefined)[];
  rawArgsHash?: Hex;
};

async function run(impl: Impl, c: Case) {
  const resource = Resource.default();
  const tx = Transaction.default();
  const deploy = (file: string) =>
    resource.deployCell(hexFrom(readFileSync(file)), tx, false);

  const plain = deploy(DEFAULT_SCRIPT_ALWAYS_SUCCESS);
  let hashLock: (secret: Uint8Array) => Script;
  if (impl === "js") {
    const jsVm = deploy(DEFAULT_SCRIPT_CKB_JS_VM);
    const code = deploy("dist/hash-lock.bc");
    hashLock = (secret) => {
      const s = jsVm.clone();
      s.args = hexFrom(
        "0x0000" +
          code.codeHash.slice(2) +
          hexFrom(hashTypeToBytes(code.hashType)).slice(2) +
          (c.rawArgsHash ?? ccc.hashCkb(secret)).slice(2),
      );
      return s;
    };
  } else {
    const bin = deploy(BIN[impl]);
    hashLock = (secret) => {
      const s = bin.clone();
      s.args = c.rawArgsHash ?? ccc.hashCkb(secret);
      return s;
    };
  }

  for (const s of c.inputs) {
    const lock = s === "" ? plain : hashLock(s);
    tx.inputs.push(
      Resource.createCellInput(resource.mockCell(lock, undefined, "0x")),
    );
  }
  tx.outputs.push(Resource.createCellOutput(plain));
  tx.outputsData.push("0x");
  tx.witnesses = c.witnesses.map((w) => w ?? "0x");

  return (await Verifier.from(resource, tx).verify()).filter(
    (r) => r.groupType === "lock" && c.inputs[r.index] !== "",
  );
}

const CASES: [string, Case, number[]][] = [
  ["right secret", { inputs: [SECRET], witnesses: [witness(SECRET)] }, [0]],
  [
    "wrong secret",
    { inputs: [SECRET], witnesses: [witness(utf8("open sesam"))] },
    [12],
  ],
  ["no witness", { inputs: [SECRET], witnesses: [] }, [11]],
  ["empty lock field", { inputs: [SECRET], witnesses: [witness()] }, [11]],
  [
    "args too short",
    { inputs: [SECRET], witnesses: [witness(SECRET)], rawArgsHash: "0x1234" },
    [10],
  ],
  [
    "3 inputs, 1 witness",
    { inputs: [SECRET, SECRET, SECRET], witnesses: [witness(SECRET)] },
    [0],
  ],
  [
    "input #1, witness #1",
    { inputs: ["", SECRET], witnesses: ["0x", witness(SECRET)] },
    [0],
  ],
  [
    "input #1, witness #0",
    { inputs: ["", SECRET], witnesses: [witness(SECRET)] },
    [11],
  ],
  [
    "2 secrets, 2 groups",
    {
      inputs: [SECRET, utf8("second")],
      witnesses: [witness(SECRET), witness(utf8("second"))],
    },
    [0, 0],
  ],
  [
    "257-byte secret",
    {
      inputs: [new Uint8Array(257).fill(9)],
      witnesses: [witness(new Uint8Array(257).fill(9))],
    },
    [0],
  ],
  [
    "not a WitnessArgs",
    { inputs: [SECRET], witnesses: [hexFrom(SECRET)] },
    [11],
  ],
  [
    "1 KB secret",
    {
      inputs: [new Uint8Array(1024).fill(7)],
      witnesses: [witness(new Uint8Array(1024).fill(7))],
    },
    [0],
  ],
];

const rows: string[] = [];
const fmt = (n: bigint | number) => Number(n).toLocaleString("en-US");

describe("hash-lock: JS (ckb-js-vm) vs Rust vs Rust lean", () => {
  test("binary size", () => {
    const size = (f: string) => fmt(statSync(f).size).padStart(9);
    console.log(
      [
        `dist/hash-lock.bc       (JS bytecode)        ${size("dist/hash-lock.bc")} bytes`,
        `ckb-js-vm               (shared VM)          ${size(DEFAULT_SCRIPT_CKB_JS_VM)} bytes`,
        `dist/hash-lock-rs       (Rust, ckb-std+mol)  ${size(BIN.rust)} bytes`,
        `dist/hash-lock-lean-rs  (Rust, no heap/mol)  ${size(BIN.lean)} bytes`,
      ].join("\n"),
    );
    expect(statSync(BIN.lean).size).toBeLessThan(statSync(BIN.rust).size);
  });

  test.each(CASES)("%s", async (name, c, expected) => {
    const res: Awaited<ReturnType<typeof run>>[] = [];
    for (const impl of IMPLS) res.push(await run(impl, c));
    const codes = (r: (typeof res)[number]) => r.map((x) => x.scriptErrorCode);
    const cycles = (r: (typeof res)[number]) =>
      r.map((x) => fmt(x.stdoutCycles ?? 0)).join(" + ");
    rows.push(
      `${name.padEnd(22)} ${res.map((r) => codes(r).join(",").padStart(5)).join(" ")}` +
        `   ${cycles(res[0]).padStart(20)} ${cycles(res[1]).padStart(16)} ${cycles(res[2]).padStart(16)}`,
    );
    for (const r of res) expect(codes(r)).toEqual(expected);
  });

  afterAll(() => {
    console.log(
      [
        `${"case".padEnd(22)} ${IMPLS.map((i) => i.padStart(5)).join(" ")}   ${"js cycles".padStart(20)} ${"rust cycles".padStart(16)} ${"lean cycles".padStart(16)}`,
        ...rows,
      ].join("\n"),
    );
  });
});
