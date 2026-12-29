/**
 * ckb-testtool hands each tx to ckb-debugger over stdin (`--tx-file -`,
 * spawnSync with `input`). Under jest's parallel workers on macOS that pipe
 * sometimes never gets closed: ckb-debugger waits in read() forever, the
 * worker waits for ckb-debugger, and `pnpm test` hangs with no error (seen
 * in week 7 and again in week 8, 50+ minutes at 0% CPU).
 *
 * Here every run writes the tx to a temp file and passes its path instead,
 * with a timeout, so a stuck run fails loudly instead of hanging.
 * Loaded through jest.config.cjs `setupFilesAfterEnv`.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ScriptVerificationResult, Verifier } from "ckb-testtool";

const TIMEOUT_MS = 60_000;
let n = 0;

type Self = { debugger: string; args: string[] };

(Verifier.prototype as unknown as Record<string, unknown>).verifyScript =
  function (
    this: Self,
    groupType: "lock" | "type",
    cellType: "input" | "output",
    index: number,
    txFile: string,
  ) {
    // removed in `finally` below, right after the run
    const file = path.join(os.tmpdir(), `ckb-tx-${process.pid}-${n++}.json`);
    fs.writeFileSync(file, txFile);
    try {
      const result = spawnSync(
        this.debugger,
        [
          ...this.args,
          ...["--tx-file", file, "--cell-type", cellType],
          ...["--script-group-type", groupType, "--cell-index", String(index)],
        ],
        { timeout: TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 },
      );
      (
        Verifier as unknown as { checkSpawnResult(r: unknown): void }
      ).checkSpawnResult(result);
      if (result.error) throw result.error;
      if (result.signal)
        throw new Error(
          `ckb-debugger killed (${result.signal}) after ${TIMEOUT_MS} ms: ${groupType} ${cellType}[${index}]`,
        );
      return new ScriptVerificationResult(
        groupType,
        cellType,
        index,
        result.status,
        result.stdout.toString(),
        result.stderr.toString(),
      );
    } finally {
      fs.rmSync(file, { force: true });
    }
  };
