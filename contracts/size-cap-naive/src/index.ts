import * as bindings from "@ckb-js-std/bindings";
import { HighLevel, log } from "@ckb-js-std/core";

/**
 * size-cap, NAIVE version (deliberately wrong, for week 3).
 *
 * Rule it is supposed to enforce: every cell carrying this type script may
 * hold at most CAP bytes of data. CAP = first script arg byte (after the 35
 * bytes ckb_js_vm puts in front of the args), default 16.
 *
 * Bug: it only looks at the FIRST output of its script group. The script runs
 * once per group, so a second cell in the same group is never inspected.
 */

const ERR_TOO_BIG = 10;

function cap(): number {
  const args = new Uint8Array(HighLevel.loadScript().args);
  return args.length > 35 ? args[35] : 16;
}

function main(): number {
  const limit = cap();
  const first = HighLevel.loadCellData(0, bindings.SOURCE_GROUP_OUTPUT);
  log.debug(`naive: output #0 of group has ${first.byteLength} bytes, cap ${limit}`);
  if (first.byteLength > limit) return ERR_TOO_BIG;
  return 0;
}

bindings.exit(main());
