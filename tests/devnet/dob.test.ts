import { ccc } from "@ckb-ccc/core";
import { buildClient, buildHolderSigner, buildSigner } from "../../lib/network";
import {
  buildCluster,
  buildDob,
  buildDobTransfer,
  buildMelt,
  dobFootprint,
  dobScripts,
  findDob,
  parseSporeData,
} from "../../lib/dob";

/**
 * Week 4: the life of one DOB on devnet. Cluster -> mint -> transfer -> melt,
 * plus the four ways the Spore scripts said no.
 * Error codes are from spore-contract lib/errors/src/error.rs.
 */

const text = (s: string) => ccc.bytesFrom(s, "utf8");

describe("DOB / Spore (devnet)", () => {
  const client = buildClient("devnet");
  const owner = buildSigner(client, "devnet");
  const holder = buildHolderSigner(client);
  const scripts = dobScripts(client, "devnet");
  let holderLock: ccc.Script;
  let clusterId: ccc.Hex;
  let dobId: ccc.Hex;

  const send = async (signer: ccc.Signer, tx: ccc.Transaction) => {
    const hash = await signer.sendTransaction(tx);
    await client.waitTransaction(hash, 0, 60_000);
    return hash;
  };

  beforeAll(async () => {
    holderLock = (await holder.getRecommendedAddressObj()).script;
    const { tx, id } = await buildCluster(
      owner,
      scripts,
      "Week 4 Garden",
      "Plants grown while learning CKB",
    );
    await send(owner, tx);
    clusterId = id;
  }, 90_000);

  test("mint into the cluster: the cluster cell goes in and comes out unchanged", async () => {
    const { tx, id } = await buildDob(owner, scripts, {
      contentType: "text/plain",
      content: text("seed #1"),
      clusterId,
    });
    const i = tx.outputs.findIndex((o) => o.type?.args === id);
    const clusterOut = tx.outputs.findIndex((o) => o.type?.args === clusterId);
    console.log(
      `mint: ${tx.inputs.length} inputs, ${tx.outputs.length} outputs, ${tx.cellDeps.length} cell deps`,
    );
    expect(clusterOut).toBeGreaterThanOrEqual(0);
    // the cluster is both spent and read as a cell dep
    expect(
      tx.cellDeps.some((d) => d.outPoint.eq(tx.inputs[0].previousOutput)),
    ).toBe(true);

    const layout = parseSporeData(tx.outputsData[i]);
    expect(layout.clusterId).toBe(clusterId);
    // capacity is exactly what the cell occupies, like week 3
    const fp = dobFootprint(tx.outputs[i].lock, tx.outputs[i].type!, layout);
    expect(tx.outputs[i].capacity).toBe(fp.capacity);
    console.log(
      `DOB ${id}: ${fp.cellBytes} + ${fp.dataBytes} bytes = ${ccc.fixedPointToString(fp.capacity)} CKB`,
    );

    await send(owner, tx);
    dobId = id;
    const found = await findDob(client, scripts, id);
    expect(ccc.bytesTo(found!.sporeData.content, "utf8")).toBe("seed #1");
  }, 90_000);

  describe("the Spore scripts say no", () => {
    test("naming a cluster without bringing it: error 6 ClusterCellNotInDep", async () => {
      const { tx } = await buildDob(
        owner,
        scripts,
        { contentType: "text/plain", content: text("stowaway"), clusterId },
        { withCluster: false },
      );
      await expect(owner.sendTransaction(tx)).rejects.toThrow(
        /Outputs\[\d+\]\.Type.*error code 6\b/,
      );
    }, 60_000);

    test("a content type that is not a MIME type: error 80 Illformed", async () => {
      const { tx } = await buildDob(owner, scripts, {
        contentType: "hello",
        content: text("x"),
      });
      await expect(owner.sendTransaction(tx)).rejects.toThrow(
        /error code 80\b/,
      );
    }, 60_000);

    test("an empty content type: error 64 InvalidContentType", async () => {
      const { tx } = await buildDob(owner, scripts, {
        contentType: "",
        content: text("x"),
      });
      await expect(owner.sendTransaction(tx)).rejects.toThrow(
        /error code 64\b/,
      );
    }, 60_000);

    test("changing the content while transferring: error 61 ModifySporePermanentField", async () => {
      const tx = await buildDobTransfer(owner, scripts, dobId, holderLock, {
        contentType: "text/plain",
        content: text("seed #9"),
        clusterId,
      });
      // reported on the INPUT: the group is keyed by the spore that already exists
      await expect(owner.sendTransaction(tx)).rejects.toThrow(
        /Inputs\[\d+\]\.Type.*error code 61\b/,
      );
    }, 60_000);
  });

  test("transfer: same id, same data, new lock, new out point", async () => {
    const before = (await findDob(client, scripts, dobId))!.cell;
    await send(
      owner,
      await buildDobTransfer(owner, scripts, dobId, holderLock),
    );
    const after = (await findDob(client, scripts, dobId))!.cell;
    expect(after.cellOutput.lock.eq(holderLock)).toBe(true);
    expect(after.outputData).toBe(before.outputData);
    expect(after.cellOutput.capacity).toBe(before.cellOutput.capacity);
    expect(after.outPoint.eq(before.outPoint)).toBe(false);
  }, 90_000);

  test("melt: the holder gets the DOB's capacity back, minus the fee", async () => {
    const cell = (await findDob(client, scripts, dobId))!.cell;
    const tx = await buildMelt(holder, scripts, dobId);
    expect(
      tx.outputs.some((o) => o.type?.codeHash === scripts.spore.codeHash),
    ).toBe(false);
    const fee = await tx.getFee(client);
    const before = await client.getBalance([holderLock]);
    await send(holder, tx);
    const delta = (await client.getBalance([holderLock])) - before;
    console.log(
      `melted ${ccc.fixedPointToString(cell.cellOutput.capacity)} CKB, got back ${ccc.fixedPointToString(delta)} (fee ${fee} shannons)`,
    );
    expect(delta).toBe(cell.cellOutput.capacity - fee);
    expect(await findDob(client, scripts, dobId)).toBeUndefined();
  }, 90_000);
});
