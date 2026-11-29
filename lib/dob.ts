import { ccc } from "@ckb-ccc/core";
import * as spore from "@ckb-ccc/spore";
import * as sporeA from "@ckb-ccc/spore/advanced";
import systemScripts from "../deployment/system-scripts.json";
import { Network } from "./network";
import { FEE_RATE } from "./transfer";

/**
 * Week 4: "Create a DOB" with the Spore protocol.
 *
 *  - A DOB (Digital Object) is ONE cell whose type script is Spore.
 *    type.args = spore id = hash of the first input + output index (Type ID
 *    style), so the id is unique and never changes for the life of the DOB.
 *  - cell data = molecule table SporeData { content_type, content, cluster_id }.
 *    The content lives on chain inside the cell: capacity grows with it.
 *  - A cluster is a cell (type Spore Cluster) holding a name and a
 *    description. A DOB that names a cluster can only be minted in a tx that
 *    also has that cluster: here the cluster cell is spent and recreated
 *    unchanged ("clusterCell" mode).
 *  - Content is immutable: a transfer may change the lock only.
 *  - Melting = spending the cell with no Spore output: the CKB comes back.
 */

export type DobScripts = {
  spore: spore.SporeScriptInfoLike;
  cluster: spore.SporeScriptInfoLike;
};

/**
 * Which Spore deployment to use. The client of both networks has the testnet
 * address prefix, so @ckb-ccc/spore would pick the testnet scripts on devnet
 * too: the OffCKB devnet ones are passed explicitly.
 * Both deployments are Spore v2, which wants a cobuild action in the witness
 * (without it the devnet one fails with error code 8).
 */
export function dobScripts(client: ccc.Client, network: Network): DobScripts {
  if (network === "devnet") {
    const d = systemScripts.devnet;
    return {
      spore: { ...(d.spore!.script as ccc.ScriptInfoLike), cobuild: true },
      cluster: {
        ...(d.spore_cluster!.script as ccc.ScriptInfoLike),
        cobuild: true,
      },
    };
  }
  return {
    spore: spore.getSporeScriptInfo(client),
    cluster: spore.getClusterScriptInfo(client),
  };
}

export type DobContent = {
  contentType: string;
  content: ccc.BytesLike;
  clusterId?: ccc.HexLike;
};

/** Create a cluster cell owned by the signer. */
export async function buildCluster(
  signer: ccc.Signer,
  scripts: DobScripts,
  name: string,
  description: string,
) {
  const { tx, id } = await spore.createSporeCluster({
    signer,
    data: { name, description },
    scriptInfo: scripts.cluster,
  });
  await tx.completeFeeBy(signer, FEE_RATE);
  return { tx, id };
}

export async function findCluster(
  client: ccc.Client,
  scripts: DobScripts,
  id: ccc.HexLike,
) {
  return spore.findCluster(client, id, [scripts.cluster]);
}

export async function findDob(
  client: ccc.Client,
  scripts: DobScripts,
  id: ccc.HexLike,
) {
  return spore.findSpore(client, id, [scripts.spore]);
}

/**
 * Mint one DOB. If it names a cluster, the cluster cell goes in as input and
 * comes out unchanged, and is also a cell dep (that is how the Spore script
 * sees it). `withCluster: false` leaves it out, to watch the mint fail.
 */
export async function buildDob(
  signer: ccc.Signer,
  scripts: DobScripts,
  data: DobContent,
  opts: { to?: ccc.ScriptLike; withCluster?: boolean } = {},
) {
  let tx = ccc.Transaction.from({});
  if (data.clusterId && opts.withCluster !== false) {
    const found = await findCluster(signer.client, scripts, data.clusterId);
    if (!found) throw new Error(`cluster ${data.clusterId} not found`);
    const { cell } = found;
    tx.addInput(cell);
    tx.addOutput(cell.cellOutput, cell.outputData);
    await tx.addCellDepInfos(
      signer.client,
      ccc.ScriptInfo.from(scripts.cluster).cellDeps,
    );
    tx.addCellDeps({ outPoint: cell.outPoint, depType: "code" });
    tx = await sporeA.prepareSporeTransaction(signer, tx, [
      sporeA.assembleTransferClusterAction(cell.cellOutput, cell.cellOutput),
    ]);
  }
  const res = await spore.createSpore({
    signer,
    data,
    to: opts.to,
    tx,
    clusterMode: "skip", // handled above, for both networks the same way
    scriptInfo: scripts.spore,
  });
  await res.tx.completeFeeBy(signer, FEE_RATE);
  return res;
}

/**
 * Give a DOB to `to`. `tamper` replaces the data of the new cell, to check
 * that the Spore script refuses a content change.
 */
export async function buildDobTransfer(
  signer: ccc.Signer,
  scripts: DobScripts,
  id: ccc.HexLike,
  to: ccc.ScriptLike,
  tamper?: DobContent,
) {
  const { tx } = await spore.transferSpore({
    signer,
    id,
    to,
    scripts: [scripts.spore],
  });
  if (tamper) {
    const i = tx.outputs.findIndex((o) => o.type?.args === ccc.hexFrom(id));
    tx.outputsData[i] = ccc.hexFrom(sporeA.packRawSporeData(tamper));
  }
  await tx.completeInputsByCapacity(signer);
  await tx.completeFeeBy(signer, FEE_RATE);
  return tx;
}

/** Destroy a DOB: the cell is spent, nothing with its type comes out. */
export async function buildMelt(
  signer: ccc.Signer,
  scripts: DobScripts,
  id: ccc.HexLike,
) {
  const { tx } = await spore.meltSpore({
    signer,
    id,
    scripts: [scripts.spore],
  });
  await tx.completeFeeBy(signer, FEE_RATE);
  return tx;
}

/** Bytes of a DOB cell's data, and the capacity that whole cell occupies. */
export function dobFootprint(
  lock: ccc.ScriptLike,
  type: ccc.ScriptLike,
  data: DobContent,
) {
  const bytes = sporeA.packRawSporeData(data);
  const cell = ccc.CellOutput.from({ lock, type, capacity: 0n });
  return {
    dataBytes: bytes.length,
    cellBytes: cell.occupiedSize,
    capacity: ccc.fixedPointFrom(cell.occupiedSize + bytes.length),
  };
}

// ---------------------------------------------------------------------------
// Reading SporeData by hand. A molecule table is:
//   total_size u32 | offset_0 u32 | offset_1 u32 | ... | field_0 | field_1 ...
// Bytes = length u32 + raw bytes. BytesOpt is empty (0 bytes) for None.
// All u32 are little-endian. The library codec does the same; this is for
// seeing where each byte goes.

export type SporeLayout = {
  totalSize: number;
  offsets: number[];
  contentType: string;
  content: Uint8Array;
  clusterId?: ccc.Hex;
};

const u32 = (b: Uint8Array, at: number) =>
  b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] * 0x1000000);

export function parseSporeData(data: ccc.BytesLike): SporeLayout {
  const b = ccc.bytesFrom(data);
  const totalSize = u32(b, 0);
  if (totalSize !== b.length)
    throw new Error(`total_size ${totalSize} != ${b.length} bytes`);
  const fieldCount = u32(b, 4) / 4 - 1;
  const offsets = Array.from({ length: fieldCount }, (_, i) =>
    u32(b, 4 + 4 * i),
  );
  const field = (i: number) => b.slice(offsets[i], offsets[i + 1] ?? totalSize);
  const bytesOf = (f: Uint8Array) => f.slice(4, 4 + u32(f, 0)); // strip length

  const cluster = fieldCount > 2 ? field(2) : new Uint8Array();
  return {
    totalSize,
    offsets,
    contentType: ccc.bytesTo(bytesOf(field(0)), "utf8"),
    content: bytesOf(field(1)),
    clusterId: cluster.length ? ccc.hexFrom(bytesOf(cluster)) : undefined,
  };
}
