/**
 * Issue and move an xUDT token whose owner is the .env key.
 *
 *   pnpm xudt info    --network testnet
 *   pnpm xudt issue   --network testnet --amount 1000000 [--to ckt1...]
 *   pnpm xudt send    --network testnet --amount 1000 --to ckt1...
 *   pnpm xudt balance --network testnet [--of ckt1...]
 */
import { parseArgs } from "node:util";
import { ccc } from "@ckb-ccc/core";
import { buildClient, buildSigner, explorerTx, Network } from "../lib/network";
import {
  buildIssue,
  buildTokenSend,
  decodeAmount,
  tokenBalance,
  tokenType,
} from "../lib/xudt";
import { ledgerOf, printLedger } from "../lib/ledger";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    network: { type: "string", default: "devnet" },
    amount: { type: "string" },
    to: { type: "string" },
    of: { type: "string" },
  },
});

async function main() {
  const cmd = positionals[0] ?? "info";
  const network = values.network as Network;
  if (network !== "devnet" && network !== "testnet") {
    throw new Error("--network must be devnet or testnet");
  }
  const client = buildClient(network);
  const signer = buildSigner(client, network);
  const { script: me } = await signer.getRecommendedAddressObj();
  const type = await tokenType(client, me);

  console.log(`network     : ${network}`);
  console.log(`owner       : ${await signer.getRecommendedAddress()}`);
  console.log(`owner lock hash = xUDT args (token id):\n  ${type.args}`);
  console.log(`xUDT code hash : ${type.codeHash} (${type.hashType})\n`);

  const lockOf = async (addr?: string) =>
    addr ? (await ccc.Address.fromString(addr, client)).script : me;

  if (cmd === "info") return;

  if (cmd === "balance") {
    const lock = await lockOf(values.of);
    console.log(`balance: ${await tokenBalance(client, lock, type)}`);
    return;
  }

  if (!values.amount) throw new Error("--amount is required");
  const amount = BigInt(values.amount);

  let tx: ccc.Transaction;
  if (cmd === "issue") {
    tx = await buildIssue(signer, await lockOf(values.to), amount);
  } else if (cmd === "send") {
    if (!values.to) throw new Error("--to is required");
    tx = await buildTokenSend(signer, type, [[await lockOf(values.to), amount]]);
  } else {
    throw new Error(`unknown command ${cmd}`);
  }

  console.log(printLedger(await ledgerOf(client, tx), `${cmd} (CKB view)`));
  console.log("token outputs:");
  tx.outputs.forEach((o, i) => {
    if (o.type?.eq(type)) {
      console.log(`  out #${i} ${decodeAmount(tx.outputsData[i])} tokens  lock ${o.lock.args}`);
    }
  });

  const hash = await signer.sendTransaction(tx);
  console.log(`\nsent ${hash}, waiting for commit...`);
  const res = await client.waitTransaction(hash, 0, 120_000);
  console.log(`status ${res?.status} at block ${res?.blockNumber}`);
  if (network === "testnet") console.log(explorerTx(hash));
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
