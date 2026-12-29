/**
 * Week 8: make a NEW testnet key of your own.
 *
 *   pnpm keygen            print a new private key and its testnet address
 *   pnpm keygen --faucet   ...and claim 100,000 testnet CKB for that address
 *
 * Why: with Type ID, whoever can spend the code cell can replace the code
 * for every cell that uses it. The code cell is locked by TESTNET_PRIVATE_KEY,
 * so that key must be yours alone. OffCKB's devnet accounts are printed in
 * its source and docs: anyone has them.
 *
 * Nothing is written to disk. Put the key in .env yourself:
 *   TESTNET_PRIVATE_KEY=0x...
 */
import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import { ccc } from "@ckb-ccc/core";
import { buildClient } from "../lib/network";

const { values } = parseArgs({
  options: { faucet: { type: "boolean", default: false } },
});

async function main() {
  const key = ccc.hexFrom(randomBytes(32));
  const signer = new ccc.SignerCkbPrivateKey(buildClient("testnet"), key);
  const address = await signer.getRecommendedAddress();
  console.log(`TESTNET_PRIVATE_KEY=${key}`);
  console.log(`address: ${address}`);
  console.log(
    "\nCopy the first line into .env (replace the old one). Do not share it.",
  );

  if (!values.faucet) return;
  const res = await fetch("https://faucet-api.nervos.org/claim_events", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      claim_event: { address_hash: address, amount: "100000" },
    }),
  });
  console.log(`faucet: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  console.log(
    "the CKB arrives in a few minutes (the faucet sends it in a batch)",
  );
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
