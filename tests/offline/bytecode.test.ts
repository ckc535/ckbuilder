import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ccc } from "@ckb-ccc/core";
import scripts from "../../deployment/scripts.json";

/**
 * The bytecode in dist/ is what the deployment records claim is on chain.
 * No node needed: compares local files only.
 */

const bytecode = readFileSync("dist/hello-world.bc");
const localHash = ccc.hashCkb(bytecode);

type Entry = { codeHash: string; hashType: string };
const deployedOn = Object.entries(scripts)
  .map(([net, s]) => [net, (s as Record<string, Entry>)["hello-world.bc"]] as const)
  .filter(([, e]) => e !== undefined);

describe("hello-world bytecode vs deployment records", () => {
  test("is deployed somewhere", () => {
    expect(deployedOn.length).toBeGreaterThan(0);
    console.log(`deployed on: ${deployedOn.map(([n]) => n).join(", ")}`);
  });

  test.each(deployedOn)(
    "%s record points at this exact bytecode (data2 = hash of the code)",
    (_net, entry) => {
      expect(entry.hashType).toBe("data2");
      expect(entry.codeHash).toBe(localHash);
    },
  );

  test("changing a single byte gives a different script identity", () => {
    const tampered = Buffer.from(bytecode);
    tampered[tampered.length - 1] ^= 0xff;
    expect(ccc.hashCkb(tampered)).not.toBe(localHash);
  });

  test("devnet migration charged 1 CKB per byte of code", () => {
    const dir = "deployment/devnet/hello-world.bc/migrations";
    const latest = readdirSync(dir).sort().at(-1)!;
    const recipe = JSON.parse(readFileSync(join(dir, latest), "utf8"))
      .cell_recipes[0];

    expect(recipe.data_hash).toBe(localHash);
    expect(BigInt(recipe.occupied_capacity)).toBe(
      BigInt(bytecode.length) * 100_000_000n,
    );
    console.log(
      `${bytecode.length} bytes of code -> ${bytecode.length} CKB for data ` +
        `(+61 CKB for the cell itself = ${bytecode.length + 61} CKB)`,
    );
  });
});
