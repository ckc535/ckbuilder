#!/usr/bin/env node
// Build the Rust contracts in rust/ (week 6) and copy the RISC-V binaries to dist/.
// rust/rust-toolchain.toml pins the compiler, so rustup picks it automatically.
import fs from "fs";
import path from "path";
import { execSync } from "child_process";

const TARGET = "riscv64imac-unknown-none-elf";
const root = path.join(process.cwd(), "rust");
const build = (extra = "") =>
  execSync(`cargo build --release --target ${TARGET} ${extra}`, {
    cwd: root,
    stdio: "inherit",
  });
const copy = (bin, out) => {
  fs.copyFileSync(bin, out);
  console.log(`${out}: ${fs.statSync(out).size} bytes`);
};

build();
fs.mkdirSync("dist", { recursive: true });
for (const name of fs.readdirSync(path.join(root, "contracts"))) {
  const bin = path.join(root, "target", TARGET, "release", name);
  if (fs.existsSync(bin)) copy(bin, path.join("dist", `${name}-rs`));
}

// Week 8: variants built with a cargo feature. Own target dir, so the
// normal build above is not overwritten.
const VARIANTS = [
  // the week-7 overflow bug on purpose: "v1" of the Type ID upgrade
  { pkg: "simple-udt", features: "wrapping-sum", out: "simple-udt-v1-rs" },
  // prints what it sees (debug syscall), for ckb-debugger
  { pkg: "simple-udt", features: "trace", out: "simple-udt-trace-rs" },
];
for (const v of VARIANTS) {
  build(`-p ${v.pkg} --features ${v.features} --target-dir target/variants`);
  const bin = path.join(root, "target/variants", TARGET, "release", v.pkg);
  copy(bin, path.join("dist", v.out));
}
