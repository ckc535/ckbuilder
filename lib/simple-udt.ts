import { ccc } from "@ckb-ccc/core";
import scripts from "../deployment/scripts.json";
import { Network } from "./network";
import type { TokenScript } from "./xudt";

/**
 * Week 7: my own token type script, rust/contracts/simple-udt, deployed as
 * "simple-udt-rs" (pnpm build:rust && pnpm deploy:one simple-udt-rs).
 *
 * Same cell layout as xUDT without extensions:
 *   type = { code_hash: hash of my binary, hash_type: data2, args: owner lock hash }
 *   data = u128 little-endian amount in the first 16 bytes
 * so every helper in lib/xudt.ts works with it once given { type, cellDeps }.
 */

type Deployed = {
  codeHash: string;
  hashType: string;
  cellDeps: { cellDep: ccc.CellDepLike }[];
};

function deployment(network: Network): Deployed {
  const d = (scripts as Record<string, Record<string, Deployed>>)[network]?.[
    "simple-udt-rs"
  ];
  if (!d)
    throw new Error(
      `simple-udt-rs is not deployed on ${network}: pnpm build:rust && pnpm deploy:one simple-udt-rs --network ${network}`,
    );
  return d;
}

/** My token owned by `ownerLock`: its type script and cell deps. */
export function simpleUdt(
  network: Network,
  ownerLock: ccc.ScriptLike,
): TokenScript {
  const d = deployment(network);
  return {
    type: ccc.Script.from({
      codeHash: d.codeHash,
      hashType: d.hashType as ccc.HashType,
      args: ccc.Script.from(ownerLock).hash(),
    }),
    cellDeps: d.cellDeps.map((c) => c.cellDep),
  };
}

/** Exit codes of rust/contracts/simple-udt, and the sUDT/xUDT code for the same case. */
export const SIMPLE_UDT_ERRORS = {
  20: "args is not 32 bytes (sUDT/xUDT: -1)",
  21: "a token cell has < 16 bytes of data (-2)",
  22: "amount sum overflows u128 (-51)",
  23: "outputs > inputs without the owner (-52)",
} as const;
