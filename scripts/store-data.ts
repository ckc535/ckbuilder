/**
 * Store a string in a cell, read it back, or rewrite it.
 *
 *   pnpm store-data --network devnet --text "hello from week 3"
 *   pnpm store-data --network devnet --text "hello" --short 1 --dry   (1 shannon short)
 *   pnpm store-data --network devnet --read 0x<tx>:0
 *   pnpm store-data --network devnet --rewrite 0x<tx>:0 --text "shorter"
 */
import { parseArgs } from "node:util";
import {
  buildClient,
  buildSigner,
  DEVNET_RPC,
  explorerTx,
  Network,
  TESTNET_RPC,
} from "../lib/network";
import { buildRewriteData, buildWriteData, minCapacity, utf8 } from "../lib/cell-data";
import { fmtCkb } from "../lib/transfer";
import { ledgerOf, printLedger } from "../lib/ledger";
import { hexToUtf8, rawLiveCell } from "../lib/raw-rpc";

const { values } = parseArgs({
  options: {
    network: { type: "string", default: "devnet" },
    text: { type: "string" },
    read: { type: "string" },
    rewrite: { type: "string" },
    short: { type: "string", default: "0" },
    dry: { type: "boolean", default: false },
  },
});

const parseOutPoint = (s: string) => {
  const [txHash, index] = s.split(":");
  return { txHash, index: Number(index ?? 0) };
};

async function readBack(network: Network, txHash: string, index: number) {
  const url = network === "devnet" ? DEVNET_RPC : TESTNET_RPC;
  const raw = await rawLiveCell(url, txHash, index);
  console.log(`get_live_cell ${txHash}:${index}`);
  console.log(`  status   ${raw.status}`);
  console.log(`  capacity ${fmtCkb(raw.capacity)}`);
  console.log(`  data     ${raw.data} (${(raw.data.length - 2) / 2} bytes)`);
  console.log(`  as utf8  "${hexToUtf8(raw.data)}"`);
}

async function main() {
  const network = values.network as Network;
  if (network !== "devnet" && network !== "testnet") {
    throw new Error("--network must be devnet or testnet");
  }
  if (values.read) {
    const { txHash, index } = parseOutPoint(values.read);
    return readBack(network, txHash, index);
  }
  if (!values.text) throw new Error("--text is required");

  const client = buildClient(network);
  const signer = buildSigner(client, network);
  const { script: lock } = await signer.getRecommendedAddressObj();
  const data = utf8(values.text);
  const shortBy = BigInt(values.short!);

  console.log(`network  : ${network}`);
  console.log(`text     : "${values.text}" (${data.length} bytes)`);
  console.log(`minimum  : ${fmtCkb(minCapacity(lock, data))} = 61 + ${data.length}`);
  if (shortBy) console.log(`short by : ${shortBy} shannons`);
  console.log();

  const tx = values.rewrite
    ? await buildRewriteData(signer, parseOutPoint(values.rewrite), data)
    : await buildWriteData(signer, data, shortBy);
  console.log(printLedger(await ledgerOf(client, tx), "planned transaction"));

  const signed = await signer.signTransaction(tx);
  if (values.dry) {
    const verdict = await client.sendTransactionDry(signed).then(
      (cycles) => `ACCEPTED (cycles ${cycles})`,
      (e: Error) => `REJECTED\n${e.message}`,
    );
    console.log(`\nDRY RUN: ${verdict}`);
    return;
  }

  const hash = await client.sendTransaction(signed);
  console.log(`\nsent ${hash}, waiting for commit...`);
  const res = await client.waitTransaction(hash, 0, 120_000);
  console.log(`status ${res?.status} at block ${res?.blockNumber}\n`);
  await readBack(network, hash, 0);
  if (values.rewrite) {
    const old = parseOutPoint(values.rewrite);
    const gone = await client.getCellLive(old);
    console.log(`\nold cell ${values.rewrite} is ${gone ? "still live (?)" : "dead"}`);
  }
  if (network === "testnet") console.log(explorerTx(hash));
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
