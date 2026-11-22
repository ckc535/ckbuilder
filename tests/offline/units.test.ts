import { ccc } from "@ckb-ccc/core";
import { minCapacity, utf8 } from "../../lib/cell-data";
import { decodeAmount, encodeAmount } from "../../lib/xudt";
import { ckb } from "../../lib/transfer";

/**
 * Week 3: the byte arithmetic behind data cells and token cells,
 * checked without a node.
 */

const SECP_LOCK = ccc.Script.from({
  codeHash: "0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8",
  hashType: "type",
  args: "0x8e42b1999f265a0078503c4acec4d5e134534297",
});

// Any xUDT-shaped type: 32-byte code hash, hash type, 32-byte owner lock hash.
const XUDT_TYPE = ccc.Script.from({
  codeHash: "0x1a1e4fef34f5982906f745b048fe7b1089647e82346074e0f32c2ece26cf6b1e",
  hashType: "type",
  args: SECP_LOCK.hash(),
});

describe("cell data and capacity", () => {
  test("occupiedSize ignores the data: it only measures CellOutput", () => {
    const out = ccc.CellOutput.from({ capacity: 0, lock: SECP_LOCK });
    expect(out.occupiedSize).toBe(61);
  });

  test.each([
    ["", 61],
    ["hi", 63],
    ["Kraven was here, week 3", 61 + 23],
  ])("min capacity for data %p is %i CKB", (text, expected) => {
    expect(minCapacity(SECP_LOCK, utf8(text))).toBe(ckb(expected));
  });

  test("utf8 counts bytes, not characters", () => {
    // "ô" and "ầ" are 2 and 3 bytes in UTF-8
    expect(utf8("tôi").length).toBe(4);
    expect(utf8("tuần").length).toBe(6);
  });
});

describe("xUDT cell layout", () => {
  test("amount is a 16-byte little-endian u128", () => {
    expect(encodeAmount(1)).toBe("0x01" + "00".repeat(15));
    expect(encodeAmount(256)).toBe("0x0001" + "00".repeat(14));
    expect(decodeAmount(encodeAmount(1_000_000n))).toBe(1_000_000n);
  });

  test("u128 max round-trips, one more does not fit", () => {
    const max = (1n << 128n) - 1n;
    expect(decodeAmount(encodeAmount(max))).toBe(max);
    expect(() => encodeAmount(max + 1n)).toThrow(/u128/);
  });

  test("token cell minimum: 8 + 53 lock + 65 type + 16 amount = 142 CKB", () => {
    expect(minCapacity(SECP_LOCK, encodeAmount(1), XUDT_TYPE)).toBe(ckb(142));
  });
});
