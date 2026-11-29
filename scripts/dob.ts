/**
 * Week 4: Digital Objects (Spore protocol).
 *
 *   pnpm dob cluster  --network devnet --name "My Garden" --desc "..."
 *   pnpm dob mint     --network devnet --text "seed #1" [--cluster 0x..] [--to ckt1..]
 *   pnpm dob mint     --network devnet --file assets/w4-sprout.svg --type image/svg+xml
 *   pnpm dob list     --network devnet          (my clusters and DOBs, with ids)
 *   pnpm dob show     --network devnet <spore id>
 *   pnpm dob transfer --network devnet <spore id> --to ckt1..
 *   pnpm dob melt     --network devnet <spore id>
 *
 * Add --dry to build and check a tx (sendTransactionDry) without sending it.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { ccc } from "@ckb-ccc/core";
import * as spore from "@ckb-ccc/spore";
import { buildClient, buildSigner, explorerTx, Network } from "../lib/network";
import { fmtCkb } from "../lib/transfer";
import { printLedger, ledgerOf } from "../lib/ledger";
import {
  buildCluster,
  buildDob,
  buildDobTransfer,
  buildMelt,
  dobFootprint,
  dobScripts,
  findCluster,
  findDob,
  parseSporeData,
} from "../lib/dob";

const parse = () =>
  parseArgs({
    allowPositionals: true,
    options: {
      network: { type: "string", default: "devnet" },
      name: { type: "string" },
      desc: { type: "string", default: "" },
      text: { type: "string" },
      file: { type: "string" },
      type: { type: "string" },
      cluster: { type: "string" },
      to: { type: "string" },
      dry: { type: "boolean", default: false },
    },
  });

let parsed: ReturnType<typeof parse>;
try {
  parsed = parse();
} catch (e) {
  // e.g. `--cluster $CL` when CL was never set in this terminal: the shell
  // drops the empty variable and --cluster ends up with no value.
  console.error(e instanceof Error ? e.message : e);
  console.error(
    "Hint: an option has no value. If you used a shell variable ($CL, $ID...), " +
      "set it first in THIS terminal (CL=0x...), or run `pnpm dob list` to see your ids.",
  );
  process.exit(1);
}
const { values, positionals } = parsed;

const hex = (b: ccc.BytesLike, max = 48) => {
  const h = ccc.hexFrom(b);
  return h.length > max + 2
    ? `${h.slice(0, max + 2)}… (${(h.length - 2) / 2} bytes)`
    : h;
};

function printLayout(data: ccc.HexLike) {
  const l = parseSporeData(data);
  const [a, b, c] = l.offsets;
  console.log("SporeData (molecule table) byte by byte:");
  console.log(`  [0..4)    total_size   = ${l.totalSize}`);
  console.log(
    `  [4..${a})   offsets      = ${l.offsets.join(", ")}  (${l.offsets.length} fields)`,
  );
  console.log(
    `  [${a}..${b})  content_type = 4-byte length + "${l.contentType}"`,
  );
  console.log(
    `  [${b}..${c})  content      = 4-byte length + ${l.content.length} bytes`,
  );
  console.log(
    `  [${c}..${l.totalSize})  cluster_id   = ${l.clusterId ? `4-byte length + ${l.clusterId}` : "(empty: None)"}`,
  );
  const isText = /^text\/|svg|json/.test(l.contentType);
  console.log(
    `  content as ${isText ? "text" : "hex"}: ${isText ? ccc.bytesTo(l.content, "utf8").slice(0, 200) : hex(l.content)}`,
  );
}

async function main() {
  const cmd = positionals[0];
  const network = values.network as Network;
  if (network !== "devnet" && network !== "testnet") {
    throw new Error("--network must be devnet or testnet");
  }
  const client = buildClient(network);
  const signer = buildSigner(client, network);
  const scripts = dobScripts(client, network);
  const lockOf = async (addr?: string) =>
    addr
      ? (await ccc.Address.fromString(addr, client)).script
      : (await signer.getRecommendedAddressObj()).script;

  console.log(`network : ${network}`);
  console.log(`signer  : ${await signer.getRecommendedAddress()}`);
  console.log(
    `spore   : ${scripts.spore.codeHash} (${scripts.spore.hashType})`,
  );
  console.log(
    `cluster : ${scripts.cluster.codeHash} (${scripts.cluster.hashType})\n`,
  );

  if (cmd === "list") {
    console.log("clusters:");
    for await (const c of spore.findSporeClustersBySigner({
      signer,
      scriptInfos: [scripts.cluster],
    })) {
      console.log(`  ${c.cell.cellOutput.type!.args}  "${c.clusterData.name}"`);
    }
    console.log("DOBs:");
    for await (const d of spore.findSporesBySigner({
      signer,
      scriptInfos: [scripts.spore],
    })) {
      const cl = d.sporeData.clusterId
        ? ` cluster ${ccc.hexFrom(d.sporeData.clusterId).slice(0, 10)}…`
        : "";
      console.log(
        `  ${d.cell.cellOutput.type!.args}  ${d.sporeData.contentType}, ${fmtCkb(d.cell.cellOutput.capacity)}${cl}`,
      );
    }
    return;
  }

  if (cmd === "show") {
    const id = positionals[1];
    if (!id) throw new Error("usage: pnpm dob show <spore id>");
    const found = await findDob(client, scripts, id);
    if (!found) {
      const cl = await findCluster(client, scripts, id);
      if (!cl)
        return console.log(
          `${id}: no live spore or cluster (melted, or wrong network)`,
        );
      console.log(
        `cluster ${id}\n  name: ${cl.clusterData.name}\n  description: ${cl.clusterData.description}`,
      );
      console.log(
        `  out point ${cl.cell.outPoint.txHash}:${cl.cell.outPoint.index}`,
      );
      return console.log(`  capacity ${fmtCkb(cl.cell.cellOutput.capacity)}`);
    }
    const { cell } = found;
    const fp = dobFootprint(
      cell.cellOutput.lock,
      cell.cellOutput.type!,
      found.sporeData,
    );
    console.log(`spore id  ${id}`);
    console.log(`out point ${cell.outPoint.txHash}:${cell.outPoint.index}`);
    console.log(`owner     lock args ${cell.cellOutput.lock.args}`);
    console.log(
      `capacity  ${fmtCkb(cell.cellOutput.capacity)} = cell ${fp.cellBytes} + data ${fp.dataBytes} bytes`,
    );
    printLayout(cell.outputData);
    return;
  }

  let tx: ccc.Transaction;
  let newId: ccc.Hex | undefined;

  if (cmd === "cluster") {
    if (!values.name) throw new Error("--name is required");
    const r = await buildCluster(signer, scripts, values.name, values.desc!);
    tx = r.tx;
    newId = r.id;
  } else if (cmd === "mint") {
    let content: Uint8Array;
    let contentType = values.type;
    if (values.file) {
      content = readFileSync(values.file);
      contentType ??= values.file.endsWith(".svg")
        ? "image/svg+xml"
        : undefined;
    } else if (values.text !== undefined) {
      content = ccc.bytesFrom(values.text, "utf8");
      contentType ??= "text/plain";
    } else throw new Error("--text or --file is required");
    if (!contentType) throw new Error("--type is required for this file");

    const data = { contentType, content, clusterId: values.cluster };
    const r = await buildDob(signer, scripts, data, {
      to: values.to ? await lockOf(values.to) : undefined,
    });
    tx = r.tx;
    newId = r.id;
  } else if (cmd === "transfer" || cmd === "melt") {
    const id = positionals[1];
    if (!id) throw new Error(`usage: pnpm dob ${cmd} <spore id>`);
    if (cmd === "transfer") {
      if (!values.to) throw new Error("--to is required");
      tx = await buildDobTransfer(signer, scripts, id, await lockOf(values.to));
    } else {
      tx = await buildMelt(signer, scripts, id);
    }
  } else {
    throw new Error(
      `unknown command ${cmd ?? "(none)"}: cluster | mint | list | show | transfer | melt`,
    );
  }

  console.log(printLedger(await ledgerOf(client, tx), `${cmd} (CKB view)`));
  tx.outputs.forEach((o, i) => {
    if (!o.type) return;
    const kind =
      o.type.codeHash === scripts.spore.codeHash
        ? "SPORE  "
        : o.type.codeHash === scripts.cluster.codeHash
          ? "CLUSTER"
          : "other  ";
    const bytes = ccc.bytesFrom(tx.outputsData[i]).length;
    console.log(
      `  out #${i} ${kind} id ${o.type.args}  ${fmtCkb(o.capacity)}, data ${bytes} bytes`,
    );
  });
  if (newId) console.log(`\nnew id: ${newId}`);
  if (cmd === "mint") {
    const i = tx.outputs.findIndex((o) => o.type?.args === newId);
    printLayout(tx.outputsData[i]);
  }

  if (values.dry) {
    // signed first: an unsigned tx fails in the lock (error -11), not in Spore
    const cycles = await client.sendTransactionDry(
      await signer.signTransaction(tx),
    );
    return console.log(`\ndry run OK, ${cycles} cycles (not sent)`);
  }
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
