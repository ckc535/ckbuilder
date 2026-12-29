import fs from "node:fs";
import { ccc } from "@ckb-ccc/core";
import { buildClient, explorerTx } from "../../lib/network";
import { TYPE_ID_CODE_HASH } from "../../lib/type-id";

/**
 * Week 8: audit the Type ID deployment on the public testnet. Read-only.
 *   TESTNET_TYPEID_DEPLOY_TX   from `pnpm type-id deploy  --bin dist/simple-udt-v1-rs --network testnet`
 *   TESTNET_TYPEID_UPGRADE_TX  from `pnpm type-id upgrade --bin dist/simple-udt-rs    --network testnet`
 */

const DEPLOY_TX = process.env.TESTNET_TYPEID_DEPLOY_TX;
const UPGRADE_TX = process.env.TESTNET_TYPEID_UPGRADE_TX;
const V1 = "dist/simple-udt-v1-rs";
const V2 = "dist/simple-udt-rs";
const suite = DEPLOY_TX && UPGRADE_TX ? describe : describe.skip;

suite("testnet Type ID audit: deploy v1, upgrade to v2", () => {
  const client = buildClient("testnet");
  let deploy: ccc.ClientTransactionResponse;
  let upgrade: ccc.ClientTransactionResponse;
  let type: ccc.Script;

  beforeAll(async () => {
    deploy = (await client.getTransaction(DEPLOY_TX!))!;
    upgrade = (await client.getTransaction(UPGRADE_TX!))!;
    console.log(
      [
        `deploy  ${DEPLOY_TX} block ${deploy.blockNumber}`,
        `        ${explorerTx(DEPLOY_TX!)}`,
        `upgrade ${UPGRADE_TX} block ${upgrade.blockNumber}`,
        `        ${explorerTx(UPGRADE_TX!)}`,
      ].join("\n"),
    );
  }, 30_000);

  test("both txs are committed, the upgrade after the deploy", () => {
    expect(deploy.status).toBe("committed");
    expect(upgrade.status).toBe("committed");
    expect(upgrade.blockNumber!).toBeGreaterThan(deploy.blockNumber!);
  });

  test("deploy: output 0 is a Type ID cell, args = hash(first input, 0), data = v1", () => {
    const tx = deploy.transaction;
    type = tx.outputs[0].type!;
    expect(type.codeHash).toBe(TYPE_ID_CODE_HASH);
    expect(type.hashType).toBe("type");
    expect(type.args).toBe(ccc.hashTypeId(tx.inputs[0], 0));
    expect(ccc.hashCkb(tx.outputsData[0])).toBe(
      ccc.hashCkb(fs.readFileSync(V1)),
    );
    console.log(
      `Type ID ${type.args}\ncode_hash for users (hash_type type) ${type.hash()}`,
    );
  });

  test("upgrade: spends the deploy cell, same type and lock, data = v2", () => {
    const tx = upgrade.transaction;
    const spent = tx.inputs.map((i) => i.previousOutput);
    expect(spent.some((o) => o.eq({ txHash: DEPLOY_TX!, index: 0 }))).toBe(
      true,
    );
    const i = tx.outputs.findIndex((o) => o.type?.eq(type));
    expect(i).toBeGreaterThanOrEqual(0);
    // only one cell with this Type ID
    expect(tx.outputs.filter((o) => o.type?.eq(type))).toHaveLength(1);
    expect(tx.outputs[i].lock.eq(deploy.transaction.outputs[0].lock)).toBe(
      true,
    );
    expect(ccc.hashCkb(tx.outputsData[i])).toBe(
      ccc.hashCkb(fs.readFileSync(V2)),
    );
    // the code_hash users put in their scripts did not move
    expect(tx.outputs[i].type!.hash()).toBe(type.hash());
  });

  test("now: the v1 cell is spent, the live code cell holds v2", async () => {
    expect(
      await client.getCellLive({ txHash: DEPLOY_TX!, index: 0 }),
    ).toBeUndefined();
    const live = await client.findSingletonCellByType(type, true);
    expect(live).toBeDefined();
    console.log(
      `live code cell ${live!.outPoint.txHash}:${live!.outPoint.index}, ${ccc.bytesFrom(live!.outputData).length} bytes`,
    );
    // if you upgraded again after the audited tx this fails: update the env
    expect(live!.outPoint.txHash).toBe(UPGRADE_TX);
    expect(ccc.hashCkb(live!.outputData)).toBe(
      ccc.hashCkb(fs.readFileSync(V2)),
    );
  }, 60_000);
});
