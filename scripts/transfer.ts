/**
 * Transfer CKB from the .env key to an address, printing what the
 * transaction actually does before (optionally) sending it.
 *
 *   pnpm transfer --network devnet  --to ckt1... --amount 100
 *   pnpm transfer --network testnet --to ckt1... --amount 100
 *   pnpm transfer --network devnet  --to ckt1... --amount 60 --dry
 *   pnpm transfer --network testnet          (no --to: print address + balance)
 */
import { parseArgs } from "node:util";
import { buildClient, buildSigner, explorerTx, Network } from "../lib/network";
import { buildTransfer, fmtCkb } from "../lib/transfer";
import { ledgerOf, printLedger } from "../lib/ledger";

const { values } = parseArgs({
  options: {
    network: { type: "string", default: "devnet" },
    to: { type: "string" },
    amount: { type: "string", default: "100" },
    dry: { type: "boolean", default: false },
  },
});

async function main() {
  const network = values.network as Network;
  if (network !== "devnet" && network !== "testnet") {
    throw new Error("--network must be devnet or testnet");
  }
  const client = buildClient(network);
  const signer = buildSigner(client, network);
  const from = await signer.getRecommendedAddress();
  const balance = await signer.getBalance();
  console.log(`network : ${network}`);
  console.log(`from    : ${from}`);
  console.log(`balance : ${fmtCkb(balance)}`);
  // No --to: just show who I am (useful to get the address for the faucet).
  if (!values.to) return;
  console.log(`to      : ${values.to}`);
  console.log(`amount  : ${values.amount} CKB\n`);

  const tx = await buildTransfer(signer, values.to, values.amount!);
  console.log(printLedger(await ledgerOf(client, tx), "planned transaction"));

  const signed = await signer.signTransaction(tx);
  if (values.dry) {
    try {
      const cycles = await client.sendTransactionDry(signed);
      console.log(`\nDRY RUN: ACCEPTED by the node (cycles ${cycles})`);
    } catch (e) {
      console.log(`\nDRY RUN: REJECTED\n${(e as Error).message}`);
      process.exitCode = 1;
    }
    return;
  }

  const hash = await client.sendTransaction(signed);
  console.log(`\nsent ${hash}, waiting for commit...`);
  const res = await client.waitTransaction(hash, 0, 120_000);
  console.log(`status ${res?.status} at block ${res?.blockNumber}`);
  if (network === "testnet") console.log(explorerTx(hash));
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
