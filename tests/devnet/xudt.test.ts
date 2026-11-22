import { ccc } from "@ckb-ccc/core";
import { buildClient, buildHolderSigner, buildSigner } from "../../lib/network";
import {
  buildIssue,
  buildTokenSend,
  decodeAmount,
  encodeAmount,
  tokenBalance,
  tokenType,
} from "../../lib/xudt";
import { FEE_RATE } from "../../lib/transfer";

/**
 * Week 3: "Create a Fungible Token" (xUDT, RFC 0052) on devnet.
 * Owner = PRIVATE_KEY (offckb #0), holder = DEVNET_HOLDER_KEY (offckb #1).
 */

const SUPPLY = 500_000n;

const dry = async (client: ccc.Client, signed: ccc.Transaction) =>
  client.sendTransactionDry(signed).then(
    () => "ACCEPTED",
    (e: Error) => `REJECTED ${e.message.replace(/\s+/g, " ").slice(0, 160)}`,
  );

describe("xUDT on devnet: owner vs holder", () => {
  const client = buildClient("devnet");
  const owner = buildSigner(client, "devnet");
  const holder = buildHolderSigner(client);
  let ownerLock: ccc.Script;
  let holderLock: ccc.Script;
  let type: ccc.Script;
  let holderBefore: bigint;

  beforeAll(async () => {
    ownerLock = (await owner.getRecommendedAddressObj()).script;
    holderLock = (await holder.getRecommendedAddressObj()).script;
    type = await tokenType(client, ownerLock);
    holderBefore = await tokenBalance(client, holderLock, type);
    console.log(`token id (owner lock hash): ${type.args}`);
  }, 30_000);

  test("owner issues to the holder: owner in type args, holder in lock", async () => {
    const tx = await buildIssue(owner, holderLock, SUPPLY);
    const out = tx.outputs[0];
    expect(out.type?.args).toBe(ownerLock.hash());
    expect(out.lock.eq(holderLock)).toBe(true);
    expect(tx.outputsData[0]).toBe(encodeAmount(SUPPLY));

    const hash = await owner.sendTransaction(tx);
    const res = await client.waitTransaction(hash, 0, 60_000);
    expect(res?.status).toBe("committed");
    console.log(`issue ${SUPPLY} -> holder: ${hash} @ block ${res?.blockNumber}`);
    expect(await tokenBalance(client, holderLock, type)).toBe(holderBefore + SUPPLY);
  }, 90_000);

  test("holder sends 120,000 back to the owner without the owner signing", async () => {
    const tx = await buildTokenSend(holder, type, [[ownerLock, 120_000n]]);
    const hash = await holder.sendTransaction(tx);
    expect((await client.waitTransaction(hash, 0, 60_000))?.status).toBe("committed");

    const amounts = tx.outputs
      .map((o, i) => (o.type?.eq(type) ? decodeAmount(tx.outputsData[i]) : null))
      .filter((a) => a !== null);
    console.log(`holder transfer ${hash}: token outputs ${amounts.join(" + ")}`);
    expect(await tokenBalance(client, holderLock, type)).toBe(
      holderBefore + SUPPLY - 120_000n,
    );
  }, 90_000);

  test("holder cannot mint: outputs = inputs + 1 is rejected", async () => {
    const tx = await buildTokenSend(holder, type, [[ownerLock, 1n]], 1n);
    const verdict = await dry(client, await holder.signTransaction(tx));
    console.log(`holder mints 1 extra -> ${verdict}`);
    expect(verdict).toMatch(/REJECTED.*ValidationFailure/);
  }, 30_000);

  test("holder can burn: outputs = inputs - 1000 is accepted", async () => {
    const tx = await buildTokenSend(holder, type, [[ownerLock, 1n]], -1000n);
    const verdict = await dry(client, await holder.signTransaction(tx));
    console.log(`holder burns 1000 -> ${verdict}`);
    expect(verdict).toBe("ACCEPTED");
  }, 30_000);

  test("a stranger cannot issue the owner's token from nothing", async () => {
    // holder signs a fresh issuance with the owner's token id but no owner input
    const tx = ccc.Transaction.from({
      outputs: [{ lock: holderLock, type }],
      outputsData: [encodeAmount(1_000n)],
    });
    await tx.addCellDepsOfKnownScripts(client, ccc.KnownScript.XUdt);
    await tx.completeInputsByCapacity(holder);
    await tx.completeFeeBy(holder, FEE_RATE);
    const verdict = await dry(client, await holder.signTransaction(tx));
    console.log(`stranger issues 1000 -> ${verdict}`);
    expect(verdict).toMatch(/REJECTED.*ValidationFailure/);
  }, 30_000);

  // Each token is its own type script, so its own script group, and each
  // group checks its own sum. A surplus in one token cannot pay for another.
  describe("conservation is per token, not per transaction", () => {
    // offckb devnet account #2: nobody in this test holds its key
    const STRANGER =
      "ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqvarm0tahu0qfkq6ktuf3wd8azaas0h24c9myfz6";

    test("holder burns 5 A and creates 5 of account #2's token C -> rejected", async () => {
      const { script: strangerLock } = await ccc.Address.fromString(STRANGER, client);
      const typeC = await tokenType(client, strangerLock);
      const tx = await buildTokenSend(holder, type, [[ownerLock, 1n]], -5n, [
        [holderLock, typeC, 5n],
      ]);
      const verdict = await dry(client, await holder.signTransaction(tx));
      console.log(`A -5, C +5 (C not mine)  -> ${verdict}`);
      expect(verdict).toMatch(/REJECTED.*Outputs\[\d+\]\.Type.*ValidationFailure/);
    }, 30_000);

    test("holder burns 5 A and mints 5 of their OWN token B -> accepted", async () => {
      const typeB = await tokenType(client, holderLock);
      const tx = await buildTokenSend(holder, type, [[ownerLock, 1n]], -5n, [
        [holderLock, typeB, 5n],
      ]);
      const verdict = await dry(client, await holder.signTransaction(tx));
      console.log(`A -5, B +5 (B is mine)   -> ${verdict}`);
      expect(verdict).toBe("ACCEPTED");
    }, 30_000);
  });
});
