/**
 * Week 8: deploy contract code with Type ID, upgrade it, and build mock
 * transactions for ckb-debugger.
 *
 *   pnpm type-id deploy  --bin dist/simple-udt-v1-rs [--network testnet]
 *   pnpm type-id upgrade --bin dist/simple-udt-rs    [--network testnet]
 *   pnpm type-id show                                [--network testnet]
 *   pnpm type-id mock    [--out mock/attack.json]    [--network testnet]
 *
 * --name (default simple-udt) names the deployment in deployment/type-id.json,
 * so several contracts can each have their own Type ID.
 *
 * `mock` writes the 12b overflow attack on my token as a ckb-debugger
 * transaction file. Its input is made up (nobody has to own tokens); its
 * cell dep is the REAL code cell, read from the chain now. So the same
 * command before and after `upgrade` shows which code a hash_type type
 * script runs:
 *   ckb-debugger --tx-file mock/attack-devnet.json --script input.0.type
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { ccc } from "@ckb-ccc/core";
import { buildClient, buildSigner, explorerTx, Network } from "../lib/network";
import { fmtCkb } from "../lib/transfer";
import { encodeAmount, U128_MAX } from "../lib/xudt";
import {
  buildTypeIdDeploy,
  buildTypeIdUpgrade,
  findCodeCell,
  mockTx,
  readRecord,
  RECORD_FILE,
  typeIdScript,
  writeRecord,
} from "../lib/type-id";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    network: { type: "string", default: "devnet" },
    name: { type: "string", default: "simple-udt" },
    bin: { type: "string" },
    out: { type: "string" },
  },
});

/** which file in dist/ has these exact bytes */
function whichBinary(data: ccc.HexLike): string {
  const h = ccc.hashCkb(data);
  if (!fs.existsSync("dist")) return "?";
  for (const f of fs.readdirSync("dist")) {
    const p = path.join("dist", f);
    if (fs.statSync(p).isFile() && ccc.hashCkb(fs.readFileSync(p)) === h)
      return p;
  }
  return "(not in dist/)";
}

async function main() {
  const cmd = positionals[0] ?? "show";
  const network = values.network as Network;
  if (network !== "devnet" && network !== "testnet")
    throw new Error("--network must be devnet or testnet");
  const name = values.name!;
  const client = buildClient(network);
  console.log(`network : ${network}`);
  console.log(`name    : ${name}`);

  const send = async (signer: ccc.Signer, tx: ccc.Transaction) => {
    const hash = await signer.sendTransaction(tx);
    console.log(`tx      : ${hash}`);
    if (network === "testnet") console.log(`explorer: ${explorerTx(hash)}`);
    console.log("waiting for the tx to be committed...");
    const res = await client.waitTransaction(hash, 0, 180_000);
    console.log(`status  : ${res?.status} @ block ${res?.blockNumber}`);
    return hash;
  };
  const readBin = () => {
    if (!values.bin) throw new Error("--bin <file> is required");
    const code = fs.readFileSync(values.bin);
    console.log(
      `bin     : ${values.bin}, ${code.length} bytes, data hash ${ccc.hashCkb(code)}`,
    );
    return code;
  };

  if (cmd === "deploy") {
    const code = readBin();
    const signer = buildSigner(client, network);
    const { tx, type } = await buildTypeIdDeploy(signer, code);
    console.log(
      `first input: ${tx.inputs[0].previousOutput.txHash}:${tx.inputs[0].previousOutput.index}`,
    );
    console.log(`Type ID   : ${type.args}  (= hashTypeId(first input, 0))`);
    console.log(`code_hash : ${type.hash()}  (hash_type type, for users)`);
    console.log(
      `capacity  : ${fmtCkb(tx.outputs[0].capacity)} in the code cell`,
    );
    const hash = await send(signer, tx);
    writeRecord(network, name, {
      args: type.args,
      codeHash: type.hash(),
      versions: [
        {
          label: path.basename(values.bin!),
          txHash: hash,
          index: 0,
          dataHash: ccc.hashCkb(code),
          size: code.length,
        },
      ],
    });
    console.log(`saved   : ${RECORD_FILE}`);
    return;
  }

  const rec = readRecord(network, name);
  const type = typeIdScript(rec.args);

  if (cmd === "upgrade") {
    const code = readBin();
    const signer = buildSigner(client, network);
    const old = await findCodeCell(client, type);
    console.log(
      `old cell: ${old.outPoint.txHash}:${old.outPoint.index} (${whichBinary(old.outputData)})`,
    );
    const tx = await buildTypeIdUpgrade(signer, type, code);
    const hash = await send(signer, tx);
    rec.versions.push({
      label: path.basename(values.bin!),
      txHash: hash,
      index: 0,
      dataHash: ccc.hashCkb(code),
      size: code.length,
    });
    writeRecord(network, name, rec);
    console.log(`code_hash: ${type.hash()} (unchanged)`);
    console.log(`saved   : ${RECORD_FILE}`);
    return;
  }

  if (cmd === "show") {
    const cell = await findCodeCell(client, type);
    console.log(`Type ID : ${rec.args}`);
    console.log(`code_hash (hash_type type): ${rec.codeHash}`);
    console.log(
      `live code cell: ${cell.outPoint.txHash}:${cell.outPoint.index}`,
    );
    console.log(
      `  ${ccc.bytesFrom(cell.outputData).length} bytes, data hash ${ccc.hashCkb(cell.outputData)}`,
    );
    console.log(`  = ${whichBinary(cell.outputData)}`);
    console.log(`  lock args ${cell.cellOutput.lock.args} (who can upgrade)`);
    console.log("versions:");
    for (const v of rec.versions) {
      const live = await client.getCellLive({
        txHash: v.txHash,
        index: v.index,
      });
      console.log(
        `  ${v.label.padEnd(18)} ${v.txHash}:${v.index} ${v.size} bytes ${live ? "LIVE" : "spent"}`,
      );
    }
    return;
  }

  if (cmd === "mock") {
    const code = await findCodeCell(client, type);
    const signer = buildSigner(client, network);
    const { script: me } = await signer.getRecommendedAddressObj();
    // a token whose owner is nobody in the tx: no owner mode
    const token = ccc.Script.from({
      codeHash: rec.codeHash,
      hashType: "type",
      args: ccc.hashCkb(
        ccc.bytesFrom("week 8: an owner who is not here", "utf8"),
      ),
    });
    const input = {
      // made up: this cell never existed, ckb-debugger takes our word for it
      outPoint: {
        txHash: ccc.hashCkb(ccc.bytesFrom("mock", "utf8")),
        index: 0,
      },
      output: ccc.CellOutput.from({ lock: me, type: token }, encodeAmount(1n)),
      data: encodeAmount(1n),
    };
    const tx = ccc.Transaction.from({
      cellDeps: [{ outPoint: code.outPoint, depType: "code" }],
      inputs: [{ previousOutput: input.outPoint }],
      // 1 token in; MAX + 2 out, which wraps to 1 without a checked add
      outputs: [
        { lock: me, type: token },
        { lock: me, type: token },
      ],
      outputsData: [encodeAmount(U128_MAX), encodeAmount(2n)],
    });
    const file = values.out ?? `mock/attack-${network}.json`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const mock = mockTx(
      tx,
      [input],
      [
        {
          outPoint: code.outPoint,
          output: code.cellOutput,
          data: code.outputData,
        },
      ],
    );
    fs.writeFileSync(file, JSON.stringify(mock, null, 2) + "\n");
    console.log(
      `code cell: ${code.outPoint.txHash}:${code.outPoint.index} = ${whichBinary(code.outputData)}`,
    );
    console.log(`token    : code_hash ${token.codeHash} (type)`);
    console.log(`wrote    : ${file}`);
    console.log(`\nckb-debugger --tx-file ${file} --script input.0.type`);
    console.log(
      `ckb-debugger --tx-file ${file} --script input.0.type --bin dist/simple-udt-v1-rs`,
    );
    return;
  }

  throw new Error(`unknown command ${cmd}: deploy | upgrade | show | mock`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
