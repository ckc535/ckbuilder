#!/usr/bin/env node
/**
 * Deploy ONE built contract and MERGE its record into deployment/scripts.json.
 *
 *   pnpm deploy:one hash-lock                    # devnet, OffCKB's default key
 *   pnpm deploy:one hash-lock --network testnet  # uses TESTNET_PRIVATE_KEY from .env
 *
 *   pnpm deploy:one hash-lock-rs                 # week 6: a Rust binary, dist/hash-lock-rs
 *
 * Why not `pnpm deploy`: it redeploys every .bc in dist/, and `offckb deploy`
 * rewrites the whole network section of scripts.json with only what it just
 * deployed (week 5: the devnet hello-world record vanished that way).
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import dotenv from "dotenv";

dotenv.config({ quiet: true });

const args = process.argv.slice(2).filter((a) => a !== "--");
const name = args.find((a) => !a.startsWith("--"));
const ni = args.indexOf("--network");
const network = ni >= 0 ? args[ni + 1] : "devnet";

if (!name) {
  console.error("usage: pnpm deploy:one <contract> [--network devnet|testnet]");
  process.exit(1);
}
// dist/<name>.bc (JS bytecode) or dist/<name> (RISC-V binary from pnpm build:rust)
const bc = [path.join("dist", `${name}.bc`), path.join("dist", name)].find(
  (f) => fs.existsSync(f) && fs.statSync(f).isFile(),
);
if (!bc) {
  console.error(`dist/${name}(.bc) not found: run pnpm build or pnpm build:rust`);
  process.exit(1);
}

const RECORD = path.join("deployment", "scripts.json");
const before = JSON.parse(fs.readFileSync(RECORD, "utf8"));

const cmd = [
  "deploy",
  "--network",
  network,
  "--target",
  bc,
  "--output",
  "deployment",
  "--yes",
];
let keyFile;
if (network === "testnet") {
  const key = process.env.TESTNET_PRIVATE_KEY;
  if (!key) {
    console.error("TESTNET_PRIVATE_KEY is missing in .env");
    process.exit(1);
  }
  // a file instead of --privkey, so the key never lands in shell history or ps
  keyFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "deploy-")), "key");
  fs.writeFileSync(keyFile, key, { mode: 0o600 });
  cmd.push("--privkey-file", keyFile);
}

console.log(`deploying ${bc} (${fs.statSync(bc).size} bytes) to ${network}...`);
const r = spawnSync("offckb", cmd, { stdio: "inherit" });
if (keyFile) fs.rmSync(path.dirname(keyFile), { recursive: true, force: true });
if (r.status !== 0) process.exit(r.status ?? 1);

// put back every record offckb dropped, keep the new one
const after = JSON.parse(fs.readFileSync(RECORD, "utf8"));
for (const [net, recs] of Object.entries(before)) {
  after[net] ??= {};
  for (const [k, v] of Object.entries(recs)) after[net][k] ??= v;
}
fs.writeFileSync(RECORD, JSON.stringify(after, null, 2) + "\n");
console.log(
  `\n${RECORD}: ${network} now has ${Object.keys(after[network]).join(", ")}`,
);
console.log(JSON.stringify(after[network][path.basename(bc)], null, 2));
