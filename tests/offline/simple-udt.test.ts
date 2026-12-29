import { readFileSync, statSync } from "node:fs";
import { ccc, hexFrom, Hex, Script, Transaction } from "@ckb-ccc/core";
import {
  DEFAULT_SCRIPT_ALWAYS_SUCCESS,
  Resource,
  ScriptVerificationResult,
  Verifier,
} from "ckb-testtool";
import { encodeAmount } from "../../lib/xudt";

/**
 * Week 7: my own token type script (rust/contracts/simple-udt) next to the
 * two standard ones, sUDT (RFC 0025) and xUDT (RFC 0052, no extension).
 *
 * Every case is ONE transaction shape, run three times: only the type
 * script's code changes. All three use type args = owner lock hash and a
 * u128 amount in the first 16 bytes of data, so the cells are identical.
 *
 * People are always-success locks with different args, so nothing is
 * signed: only the type script decides.
 *   owner    owns token A
 *   holder   owns token B
 *   stranger owns token C
 */

type Impl = "mine" | "sudt" | "xudt" | "v1";
const IMPLS: Impl[] = ["mine", "sudt", "xudt"];
const BIN: Record<Impl, string> = {
  mine: "dist/simple-udt-rs",
  // week 8: mine built with --features wrapping-sum (the overflow bug)
  v1: "dist/simple-udt-v1-rs",
  sudt: "tests/fixtures/sudt",
  xudt: "tests/fixtures/xudt",
};

type Who = "owner" | "holder" | "stranger";
type Token = "A" | "B" | "C";
const OWNER_OF: Record<Token, Who> = { A: "owner", B: "holder", C: "stranger" };

type Cell = {
  who: Who;
  /** no token: a plain CKB cell */
  token?: Token;
  amount?: bigint;
  /** raw data instead of encodeAmount(amount) */
  data?: Hex;
};
type Case = {
  inputs: Cell[];
  outputs: Cell[];
  /** replace the token's type args (default: owner lock hash) */
  args?: Hex;
};

const U128_MAX = (1n << 128n) - 1n;

async function run(impl: Impl, c: Case) {
  const resource = Resource.default();
  const tx = Transaction.default();
  const always = resource.deployCell(
    hexFrom(readFileSync(DEFAULT_SCRIPT_ALWAYS_SUCCESS)),
    tx,
    false,
  );
  const code = resource.deployCell(hexFrom(readFileSync(BIN[impl])), tx, false);

  const lockOf = (who: Who): Script => {
    const s = always.clone();
    s.args = hexFrom(ccc.bytesFrom(who, "utf8"));
    return s;
  };
  const typeOf = (t: Token): Script => {
    const s = code.clone();
    s.args = c.args ?? lockOf(OWNER_OF[t]).hash();
    return s;
  };
  const dataOf = (x: Cell): Hex =>
    x.data ?? (x.token ? encodeAmount(x.amount ?? 0n) : "0x");

  for (const x of c.inputs) {
    const cell = resource.mockCell(
      lockOf(x.who),
      x.token ? typeOf(x.token) : undefined,
      dataOf(x),
    );
    tx.inputs.push(Resource.createCellInput(cell));
  }
  for (const x of c.outputs) {
    tx.outputs.push(
      Resource.createCellOutput(
        lockOf(x.who),
        x.token ? typeOf(x.token) : undefined,
      ),
    );
    tx.outputsData.push(dataOf(x));
  }

  // one result per type group (= per token); name it by the token
  const side = { input: c.inputs, output: c.outputs };
  const res: Partial<Record<Token, ScriptVerificationResult>> = {};
  for (const r of await Verifier.from(resource, tx).verify()) {
    if (r.groupType !== "type") continue;
    const token = side[r.cellType][r.index]?.token;
    if (token) res[token] = r;
  }
  return res;
}

/** expected outcome per token: true = accepted (0), false = rejected */
type Want = Partial<Record<Token, boolean>>;

const A = (who: Who, amount: bigint): Cell => ({ who, token: "A", amount });
const CKB = (who: Who): Cell => ({ who });

const CASES: [string, Case, Want][] = [
  // --- the 5 owner/holder cases of week 3 (tests/devnet/xudt.test.ts) ---
  [
    "1 owner issues 500,000 to holder",
    { inputs: [CKB("owner")], outputs: [A("holder", 500_000n)] },
    { A: true },
  ],
  [
    "2 holder sends 120,000 to owner",
    {
      inputs: [A("holder", 500_000n), CKB("holder")],
      outputs: [A("owner", 120_000n), A("holder", 380_000n)],
    },
    { A: true },
  ],
  [
    "3 holder mints 1 extra",
    {
      inputs: [A("holder", 380_000n)],
      outputs: [A("owner", 1n), A("holder", 380_000n)],
    },
    { A: false },
  ],
  [
    "4 holder burns 1,000",
    { inputs: [A("holder", 380_000n)], outputs: [A("holder", 379_000n)] },
    { A: true },
  ],
  [
    "5 stranger issues A from nothing",
    { inputs: [CKB("stranger")], outputs: [A("stranger", 1_000n)] },
    { A: false },
  ],
  // --- conservation is per token (week 3, the last two cases) ---
  [
    "6 burn 5 A, create 5 C (not mine)",
    {
      inputs: [A("holder", 100n)],
      outputs: [A("holder", 95n), { who: "holder", token: "C", amount: 5n }],
    },
    { A: true, C: false },
  ],
  [
    "7 burn 5 A, mint 5 B (mine)",
    {
      inputs: [A("holder", 100n)],
      outputs: [A("holder", 95n), { who: "holder", token: "B", amount: 5n }],
    },
    { A: true, B: true },
  ],
  // --- new this week ---
  [
    "8 owner lock only in an OUTPUT",
    { inputs: [CKB("holder")], outputs: [A("owner", 1_000n)] },
    { A: false },
  ],
  [
    "9 burn everything (no token output)",
    { inputs: [A("holder", 1_000n)], outputs: [CKB("holder")] },
    { A: true },
  ],
  [
    "10 output data 15 bytes",
    {
      inputs: [A("holder", 1_000n)],
      outputs: [
        { who: "holder", token: "A", data: hexFrom(new Uint8Array(15)) },
      ],
    },
    { A: false },
  ],
  [
    "11 data = amount + 4 extra bytes",
    {
      inputs: [A("holder", 1_000n)],
      outputs: [
        {
          who: "holder",
          token: "A",
          data: (encodeAmount(1_000n) + "cafebabe") as Hex,
        },
      ],
    },
    { A: true },
  ],
  [
    "12 inputs sum overflows u128",
    {
      inputs: [A("holder", U128_MAX), A("holder", 1n)],
      outputs: [A("holder", 1n)],
    },
    { A: false },
  ],
  [
    "12b outputs sum overflows (attack)",
    {
      // without a checked add, MAX + 2 wraps to 1 <= 1: 2^128 tokens from 1
      inputs: [A("holder", 1n)],
      outputs: [A("holder", U128_MAX), A("holder", 2n)],
    },
    { A: false },
  ],
  [
    "13 owner mode, output data 3 bytes",
    {
      inputs: [CKB("owner")],
      outputs: [{ who: "holder", token: "A", data: "0x010203" }],
    },
    { A: true },
  ],
  [
    "13b holder spends that 3-byte cell",
    {
      inputs: [
        { who: "holder", token: "A", data: "0x010203" },
        A("holder", 10n),
      ],
      outputs: [A("holder", 10n)],
    },
    { A: false },
  ],
  [
    "14 args 20 bytes, holder moves",
    {
      inputs: [A("holder", 10n)],
      outputs: [A("holder", 10n)],
      args: hexFrom(new Uint8Array(20).fill(1)),
    },
    { A: false },
  ],
];

const fmt = (n: number) => n.toLocaleString("en-US");
const rows: string[] = [];

describe("simple-udt (mine) vs sUDT vs xUDT", () => {
  test("binary size", () => {
    const line = (i: Impl) =>
      `${i.padEnd(5)} ${BIN[i].padEnd(22)} ${fmt(statSync(BIN[i]).size).padStart(7)} bytes`;
    console.log(IMPLS.map(line).join("\n"));
    expect(statSync(BIN.mine).size).toBeLessThan(statSync(BIN.xudt).size);
  });

  test.each(CASES)("%s", async (name, c, want) => {
    const tokens = Object.keys(want) as Token[];
    const cells: string[] = [];
    for (const impl of IMPLS) {
      const res = await run(impl, c);
      const shown = tokens.map((t) => {
        const r = res[t]!;
        return `${t}:${r.scriptErrorCode}`;
      });
      const cycles = tokens
        .map((t) => fmt(res[t]!.stdoutCycles ?? 0))
        .join("+");
      cells.push(`${shown.join(" ").padEnd(10)} ${cycles.padStart(13)}`);
      for (const t of tokens)
        expect([impl, t, res[t]!.scriptErrorCode === 0]).toEqual([
          impl,
          t,
          want[t],
        ]);
    }
    rows.push(`${name.padEnd(36)} ${cells.join(" | ")}`);
  });

  afterAll(() => {
    const head = (i: Impl) =>
      `${(i + " code").padEnd(10)} ${"cycles".padStart(13)}`;
    console.log(
      [`${"case".padEnd(36)} ${IMPLS.map(head).join(" | ")}`, ...rows].join(
        "\n",
      ),
    );
  });
});

/**
 * Week 8: the "v1" that the Type ID deployment starts with is my token with
 * the week-7 bug put back (wrapping add). Same 16 cases: it must differ from
 * the fixed build in exactly one, the 12b attack.
 */
describe("week 8: v1 (wrapping add) vs v2 (checked add)", () => {
  const differ: string[] = [];
  test.each(CASES)("%s", async (name, c, want) => {
    const v1 = await run("v1", c);
    const v2 = await run("mine", c);
    for (const t of Object.keys(want) as Token[]) {
      const a = v1[t]!.scriptErrorCode;
      const b = v2[t]!.scriptErrorCode;
      if (a !== b) differ.push(`${name}: v1 ${t}:${a}, v2 ${t}:${b}`);
    }
  });
  test("only the two overflow cases differ", () => {
    console.log(differ.join("\n"));
    expect(differ).toEqual([
      // both reject, for a different reason: v1's wrapped sum is 0 < 1
      "12 inputs sum overflows u128: v1 A:23, v2 A:22",
      // the attack: v1 accepts it
      "12b outputs sum overflows (attack): v1 A:0, v2 A:22",
    ]);
  });
});
