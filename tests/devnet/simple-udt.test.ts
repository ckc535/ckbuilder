import { ccc } from "@ckb-ccc/core";
import { buildClient, buildHolderSigner, buildSigner } from "../../lib/network";
import { FEE_RATE } from "../../lib/transfer";
import {
  buildIssue,
  buildTokenSend,
  encodeAmount,
  tokenBalance,
  tokenType,
  TokenScript,
} from "../../lib/xudt";
import { simpleUdt } from "../../lib/simple-udt";

/**
 * Week 7: the owner/holder cases of week 3 (tests/devnet/xudt.test.ts), run
 * on the standard xUDT AND on my own token (rust/contracts/simple-udt).
 * Needs simple-udt deployed: pnpm build:rust && pnpm deploy:one simple-udt-rs
 *
 * Owner = offckb #0 (PRIVATE_KEY), holder = offckb #1 (DEVNET_HOLDER_KEY).
 * Each "rejected" case is a dry run: the node runs the scripts and reports
 * the error, nothing is committed.
 */

const SUPPLY = 500_000n;
// offckb devnet account #2: nobody in this test holds its key
const STRANGER =
  "ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqvarm0tahu0qfkq6ktuf3wd8azaas0h24c9myfz6";

type Impl = "xudt" | "mine";
const rows: string[] = [];

describe.each<Impl>(["xudt", "mine"])(
  "%s on devnet: owner vs holder",
  (impl) => {
    const client = buildClient("devnet");
    const owner = buildSigner(client, "devnet");
    const holder = buildHolderSigner(client);
    let ownerLock: ccc.Script;
    let holderLock: ccc.Script;
    let token: TokenScript | undefined; // undefined = xUDT
    let type: ccc.Script;
    let holderBefore: bigint;

    const typeOf = async (lock: ccc.Script) =>
      impl === "mine"
        ? simpleUdt("devnet", lock).type
        : await tokenType(client, lock);

    /** dry run: "ACCEPTED (cycles)" or "REJECTED <where> <code>" */
    const dry = async (tx: ccc.Transaction) => {
      try {
        const cycles = await client.sendTransactionDry(
          await holder.signTransaction(tx),
        );
        return `ACCEPTED ${cycles} cycles`;
      } catch (e) {
        const m = (e as Error).message;
        const where = m.match(/(Inputs|Outputs)\[\d+\]\.Type/)?.[0] ?? "?";
        const code = m.match(/error code (-?\d+)/)?.[1] ?? "?";
        return `REJECTED ${where} code ${code}`;
      }
    };
    const record = (name: string, verdict: string) => {
      rows.push(`${impl.padEnd(5)} ${name.padEnd(30)} ${verdict}`);
      console.log(`${impl}: ${name} -> ${verdict}`);
    };

    beforeAll(async () => {
      ownerLock = (await owner.getRecommendedAddressObj()).script;
      holderLock = (await holder.getRecommendedAddressObj()).script;
      token = impl === "mine" ? simpleUdt("devnet", ownerLock) : undefined;
      type = await typeOf(ownerLock);
      holderBefore = await tokenBalance(client, holderLock, type);
      console.log(
        `${impl}: code_hash ${type.codeHash} (${type.hashType}), args ${type.args}`,
      );
    }, 30_000);

    test("1 owner issues 500,000 to the holder", async () => {
      const tx = await buildIssue(owner, holderLock, SUPPLY, token);
      expect(tx.outputs[0].type?.eq(type)).toBe(true);
      const hash = await owner.sendTransaction(tx);
      const res = await client.waitTransaction(hash, 0, 60_000);
      expect(res?.status).toBe("committed");
      record("1 owner issues", `committed ${hash} @ block ${res?.blockNumber}`);
      expect(await tokenBalance(client, holderLock, type)).toBe(
        holderBefore + SUPPLY,
      );
    }, 90_000);

    test("2 holder sends 120,000 back to the owner", async () => {
      const tx = await buildTokenSend(
        holder,
        type,
        [[ownerLock, 120_000n]],
        0n,
        [],
        token?.cellDeps,
      );
      record("2 holder sends 120,000", await dry(tx));
      const hash = await holder.sendTransaction(tx);
      expect((await client.waitTransaction(hash, 0, 60_000))?.status).toBe(
        "committed",
      );
      expect(await tokenBalance(client, holderLock, type)).toBe(
        holderBefore + SUPPLY - 120_000n,
      );
    }, 90_000);

    test("3 holder mints 1 extra: rejected", async () => {
      const tx = await buildTokenSend(
        holder,
        type,
        [[ownerLock, 1n]],
        1n,
        [],
        token?.cellDeps,
      );
      const v = await dry(tx);
      record("3 holder mints 1", v);
      expect(v).toMatch(/^REJECTED .*Type code (23|-52)$/);
    }, 30_000);

    test("4 holder burns 1,000: accepted", async () => {
      const tx = await buildTokenSend(
        holder,
        type,
        [[ownerLock, 1n]],
        -1000n,
        [],
        token?.cellDeps,
      );
      const v = await dry(tx);
      record("4 holder burns 1,000", v);
      expect(v).toMatch(/^ACCEPTED/);
    }, 30_000);

    test("5 a stranger issues the owner's token from nothing: rejected", async () => {
      const tx = ccc.Transaction.from({
        outputs: [{ lock: holderLock, type }],
        outputsData: [encodeAmount(1_000n)],
      });
      if (token) tx.addCellDeps(...token.cellDeps);
      else await tx.addCellDepsOfKnownScripts(client, ccc.KnownScript.XUdt);
      await tx.completeInputsByCapacity(holder);
      await tx.completeFeeBy(holder, FEE_RATE);
      const v = await dry(tx);
      record("5 stranger issues", v);
      expect(v).toMatch(/^REJECTED Outputs\[0\]\.Type code (23|-52)$/);
    }, 30_000);

    test("6 burn 5 A, create 5 of account #2's token C: rejected", async () => {
      const { script: strangerLock } = await ccc.Address.fromString(
        STRANGER,
        client,
      );
      const typeC = await typeOf(strangerLock);
      const tx = await buildTokenSend(
        holder,
        type,
        [[ownerLock, 1n]],
        -5n,
        [[holderLock, typeC, 5n]],
        token?.cellDeps,
      );
      const v = await dry(tx);
      record("6 A -5, C +5 (C not mine)", v);
      expect(v).toMatch(/^REJECTED Outputs\[\d+\]\.Type code (23|-52)$/);
    }, 30_000);

    test("7 burn 5 A, mint 5 of the holder's OWN token B: accepted", async () => {
      const typeB = await typeOf(holderLock);
      const tx = await buildTokenSend(
        holder,
        type,
        [[ownerLock, 1n]],
        -5n,
        [[holderLock, typeB, 5n]],
        token?.cellDeps,
      );
      const v = await dry(tx);
      record("7 A -5, B +5 (B is mine)", v);
      expect(v).toMatch(/^ACCEPTED/);
    }, 30_000);
  },
);

afterAll(() => console.log(rows.join("\n")));
