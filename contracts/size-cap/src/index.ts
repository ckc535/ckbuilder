import * as bindings from "@ckb-js-std/bindings";
import { HighLevel, log } from "@ckb-js-std/core";

/**
 * size-cap, FIXED version.
 *
 * Every output cell carrying this type script may hold at most CAP bytes of
 * data (CAP = first script arg byte after ckb_js_vm's 35-byte prefix,
 * default 16). The script runs once for the whole group, so it must walk
 * every cell of the group, not just index 0.
 * Inputs are not checked: consuming an old oversized cell is always allowed.
 */

const ERR_TOO_BIG = 10;

function cap(): number {
  const args = new Uint8Array(HighLevel.loadScript().args);
  return args.length > 35 ? args[35] : 16;
}

function main(): number {
  const limit = cap();
  let i = 0;
  for (const data of new HighLevel.QueryIter(
    HighLevel.loadCellData,
    bindings.SOURCE_GROUP_OUTPUT,
  )) {
    log.debug(`fixed: group output #${i} has ${data.byteLength} bytes, cap ${limit}`);
    if (data.byteLength > limit) return ERR_TOO_BIG + i;
    i++;
  }
  log.debug(`fixed: checked ${i} output(s)`);
  return 0;
}

bindings.exit(main());
