import { ccc } from "@ckb-ccc/core";
import scripts from "../../deployment/scripts.json";
import { buildClient, explorerTx } from "../../lib/network";
import { decodeAmount } from "../../lib/xudt";

/**
 * Week 7: audit my own token on the public testnet. Read-only.
 *   TESTNET_SIMPLE_UDT_ISSUE_TX  from `pnpm xudt issue --impl mine --network testnet ...`
 *   TESTNET_SIMPLE_UDT_SEND_TX   from `pnpm xudt send  --impl mine --network testnet ...` (optional)
 */

const ISSUE_TX = process.env.TESTNET_SIMPLE_UDT_ISSUE_TX;
const SEND_TX = process.env.TESTNET_SIMPLE_UDT_SEND_TX;
const code = (
  scripts as Record<
    string,
    Record<string, { codeHash: string; hashType: string }>
  >
).testnet?.["simple-udt-rs"];
const suite = ISSUE_TX && code ? describe : describe.skip;

suite("testnet simple-udt audit", () => {
  const client = buildClient("testnet");
  let issue: ccc.ClientTransactionResponse;

  const isMine = (o: ccc.CellOutput) =>
    o.type?.codeHash === code!.codeHash && o.type.hashType === code!.hashType;

  beforeAll(async () => {
    issue = (await client.getTransaction(ISSUE_TX!))!;
    console.log(
      `issue ${ISSUE_TX} block ${issue.blockNumber}\n${explorerTx(ISSUE_TX!)}`,
    );
  }, 30_000);

  test("the issue tx is committed", () => {
    expect(issue.status).toBe("committed");
  });

  test("its token output is typed by MY binary, args = an input's lock hash (owner mode)", async () => {
    const tx = issue.transaction;
    const i = tx.outputs.findIndex(isMine);
    expect(i).toBeGreaterThanOrEqual(0);
    const type = tx.outputs[i].type!;
    expect(ccc.bytesFrom(type.args).length).toBe(32);

    const inputLocks: string[] = [];
    let tokenInputs = 0;
    for (const input of tx.inputs) {
      await input.completeExtraInfos(client);
      inputLocks.push(input.cellOutput!.lock.hash());
      if (isMine(input.cellOutput!)) tokenInputs++;
    }
    expect(inputLocks).toContain(type.args);
    // no token in the inputs: these tokens were created from nothing
    expect(tokenInputs).toBe(0);
    console.log(
      `token id ${type.args}\nissued ${decodeAmount(tx.outputsData[i])} tokens, cell ${ccc.fixedPointToString(tx.outputs[i].capacity)} CKB`,
    );
  }, 60_000);

  (SEND_TX ? test : test.skip)(
    "the send tx keeps the total: outputs <= inputs",
    async () => {
      const tx = (await client.getTransaction(SEND_TX!))!.transaction;
      const tokenId = issue.transaction.outputs.find(isMine)!.type!.args;
      let inSum = 0n;
      let ownerHere = false;
      for (const input of tx.inputs) {
        await input.completeExtraInfos(client);
        if (input.cellOutput?.lock.hash() === tokenId) ownerHere = true;
        if (input.cellOutput && isMine(input.cellOutput))
          inSum += decodeAmount(input.outputData!);
      }
      const outSum = tx.outputs.reduce(
        (s, o, i) => (isMine(o) ? s + decodeAmount(tx.outputsData[i]) : s),
        0n,
      );
      // If the sender is the owner, the tx runs in owner mode and the sum rule
      // is never checked on chain: only a holder's send really tests it.
      console.log(
        `send ${SEND_TX}: tokens in ${inSum}, out ${outSum}, owner mode: ${ownerHere ? "yes" : "no"}`,
      );
      expect(outSum).toBeLessThanOrEqual(inSum);
      expect(inSum).toBeGreaterThan(0n);
    },
    60_000,
  );
});
