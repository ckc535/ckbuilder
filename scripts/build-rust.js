#!/usr/bin/env node
// Build the Rust contracts in rust/ (week 6) and copy the RISC-V binaries to dist/.
// rust/rust-toolchain.toml pins the compiler, so rustup picks it automatically.
import fs from "fs";
import path from "path";
import { execSync } from "child_process";

const TARGET = "riscv64imac-unknown-none-elf";
const root = path.join(process.cwd(), "rust");
execSync(`cargo build --release --target ${TARGET}`, {
  cwd: root,
  stdio: "inherit",
});

fs.mkdirSync("dist", { recursive: true });
for (const name of fs.readdirSync(path.join(root, "contracts"))) {
  const bin = path.join(root, "target", TARGET, "release", name);
  if (!fs.existsSync(bin)) continue;
  const out = path.join("dist", `${name}-rs`);
  fs.copyFileSync(bin, out);
  console.log(`${out}: ${fs.statSync(out).size} bytes`);
}
