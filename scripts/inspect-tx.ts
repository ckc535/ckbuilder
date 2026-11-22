/**
 * Print the parts of a committed transaction the way RFC 0022 lists them:
 * version, cell_deps, header_deps, inputs, outputs, outputs_data, witnesses.
 *
 *   pnpm inspect --network testnet 0x<tx hash>
 */
import { parseArgs } from "node:util";
import { ccc } from "@ckb-ccc/core";
import { buildClient, Network } from "../lib/network";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { network: { type: "string", default: "devnet" } },
});

const short = (h: string) => (h.length > 22 ? `${h.slice(0, 12)}…${h.slice(-8)}` : h);
const bytes = (h: string) => (h.length - 2) / 2;

async function main() {
  const hash = positionals[0];
  if (!hash) throw new Error("usage: pnpm inspect --network <net> 0x<tx hash>");
  const client = buildClient(values.network as Network);
  const res = await client.getTransaction(hash);
  if (!res) throw new Error(`${hash} not found`);
  const tx = res.transaction;

  console.log(`${hash}  ${res.status} @ block ${res.blockNumber}\n`);
  console.log(`version      ${tx.version}`);

  console.log(`cell_deps    ${tx.cellDeps.length}   (read, not consumed)`);
  for (const d of tx.cellDeps) {
    console.log(`  ${d.depType.padEnd(9)} ${short(d.outPoint.txHash)}:${d.outPoint.index}`);
  }
  console.log(`header_deps  ${tx.headerDeps.length}`);

  console.log(`inputs       ${tx.inputs.length}   (consumed)`);
  for (const [i, input] of tx.inputs.entries()) {
    await input.completeExtraInfos(client);
    const o = input.cellOutput!;
    console.log(
      `  #${i} ${short(input.previousOutput.txHash)}:${input.previousOutput.index}` +
        `  ${ccc.fixedPointToString(o.capacity)} CKB  lock ${short(o.lock.hash())}` +
        (o.type ? `  type ${short(o.type.hash())}` : ""),
    );
  }

  console.log(`outputs      ${tx.outputs.length}   (created)`);
  tx.outputs.forEach((o, i) => {
    console.log(
      `  #${i} ${ccc.fixedPointToString(o.capacity)} CKB  lock ${short(o.lock.hash())}` +
        (o.type ? `  type ${short(o.type.hash())}` : "") +
        `  data ${bytes(tx.outputsData[i])} B`,
    );
  });

  console.log(`witnesses    ${tx.witnesses.length}`);
  tx.witnesses.forEach((w, i) => console.log(`  #${i} ${bytes(w)} bytes`));

  const fee = await tx.getFee(client);
  console.log(`\nfee = inputs - outputs = ${fee} shannons`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
