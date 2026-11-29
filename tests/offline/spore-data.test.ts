import { ccc } from "@ckb-ccc/core";
import * as sporeA from "@ckb-ccc/spore/advanced";
import { dobFootprint, parseSporeData } from "../../lib/dob";

/**
 * Week 4: where each byte of a DOB goes, without touching a chain.
 * The hand parser in lib/dob.ts must agree with the library codec.
 */

const lock = ccc.Script.from({
  codeHash: "0x" + "00".repeat(32),
  hashType: "type",
  args: "0x" + "00".repeat(20),
});
const sporeType = ccc.Script.from({
  codeHash: "0x" + "11".repeat(32),
  hashType: "data2",
  args: "0x" + "22".repeat(32),
});
const text = (s: string) => ccc.bytesFrom(s, "utf8");
const CLUSTER = ("0x" + "ab".repeat(32)) as ccc.Hex;

describe("SporeData layout", () => {
  test("no cluster: 3 offsets, cluster_id takes 0 bytes", () => {
    const packed = sporeA.packRawSporeData({
      contentType: "text/plain",
      content: text("hello DOB"),
    });
    // 4 total + 3*4 offsets + (4+10) type + (4+9) content + 0 cluster
    expect(packed.length).toBe(16 + 14 + 13);
    const l = parseSporeData(packed);
    expect(l.offsets).toEqual([16, 30, 43]);
    expect(l.contentType).toBe("text/plain");
    expect(ccc.bytesTo(l.content, "utf8")).toBe("hello DOB");
    expect(l.clusterId).toBeUndefined();
  });

  test("with cluster: 4 + 32 more bytes, same parser", () => {
    const without = sporeA.packRawSporeData({
      contentType: "text/plain",
      content: text("seed #1"),
    });
    const withCl = sporeA.packRawSporeData({
      contentType: "text/plain",
      content: text("seed #1"),
      clusterId: CLUSTER,
    });
    expect(withCl.length - without.length).toBe(36);
    expect(parseSporeData(withCl).clusterId).toBe(CLUSTER);
  });

  test("hand parser == library codec", () => {
    for (const d of [
      { contentType: "text/plain", content: text("") },
      {
        contentType: "image/svg+xml",
        content: text("<svg/>"),
        clusterId: CLUSTER,
      },
      { contentType: "application/json", content: text('{"dna":"0a1b"}') },
    ]) {
      const packed = sporeA.packRawSporeData(d);
      const mine = parseSporeData(packed);
      const lib = sporeA.unpackToRawSporeData(packed);
      expect(mine.contentType).toBe(lib.contentType);
      expect(ccc.hexFrom(mine.content)).toBe(ccc.hexFrom(lib.content));
      expect(mine.clusterId).toBe(
        lib.clusterId ? ccc.hexFrom(lib.clusterId) : undefined,
      );
    }
  });

  test("a wrong total_size is caught", () => {
    const packed = sporeA.packRawSporeData({
      contentType: "text/plain",
      content: text("x"),
    });
    expect(() => parseSporeData(packed.slice(0, -1))).toThrow(/total_size/);
  });
});

describe("DOB capacity", () => {
  test("a Spore cell is 126 bytes before data (61 + 65 for the type)", () => {
    const fp = dobFootprint(lock, sporeType, {
      contentType: "text/plain",
      content: text("hello DOB"),
    });
    expect(fp.cellBytes).toBe(126);
    expect(fp.capacity).toBe(ccc.fixedPointFrom(126 + 43)); // 169 CKB, as on devnet
  });

  test("every content byte costs exactly 1 CKB more", () => {
    const base = dobFootprint(lock, sporeType, {
      contentType: "text/plain",
      content: text("a"),
    });
    const more = dobFootprint(lock, sporeType, {
      contentType: "text/plain",
      content: text("a".repeat(101)),
    });
    expect(more.capacity - base.capacity).toBe(ccc.fixedPointFrom(100));
  });

  test("the content type is paid for too", () => {
    const a = dobFootprint(lock, sporeType, {
      contentType: "text/plain",
      content: text("x"),
    });
    const b = dobFootprint(lock, sporeType, {
      contentType: "image/svg+xml",
      content: text("x"),
    });
    expect(b.dataBytes - a.dataBytes).toBe(
      "image/svg+xml".length - "text/plain".length,
    );
  });
});
