import { ccc, CellDepInfoLike, KnownScript, Script } from "@ckb-ccc/core";
import systemScripts from "../deployment/system-scripts.json";
import dotenv from "dotenv";
dotenv.config({ quiet: true });

export type Network = "devnet" | "testnet";

/** Devnet RPC goes through the OffCKB proxy (28114), not the node itself (8114). */
export const DEVNET_RPC = "http://127.0.0.1:28114";
export const TESTNET_RPC = "https://testnet.ckb.dev/rpc";

/** Which .env variable holds the key for each network. */
const KEY_VAR: Record<Network, string> = {
  devnet: "PRIVATE_KEY",
  testnet: "TESTNET_PRIVATE_KEY",
};

type KnownScriptType = Pick<Script, "codeHash" | "hashType"> & {
  cellDeps: CellDepInfoLike[];
};

const devnet = systemScripts.devnet;
const DEVNET_SCRIPTS: Record<string, KnownScriptType> = {
  [KnownScript.Secp256k1Blake160]: devnet.secp256k1_blake160_sighash_all!
    .script as KnownScriptType,
  [KnownScript.Secp256k1Multisig]: devnet.secp256k1_blake160_multisig_all!
    .script as KnownScriptType,
  [KnownScript.NervosDao]: devnet.dao!.script as KnownScriptType,
  [KnownScript.AnyoneCanPay]: devnet.anyone_can_pay!.script as KnownScriptType,
  [KnownScript.OmniLock]: devnet.omnilock!.script as KnownScriptType,
  [KnownScript.XUdt]: devnet.xudt!.script as KnownScriptType,
};

export const buildClient = (network: Network): ccc.Client => {
  if (network === "devnet") {
    return new ccc.ClientPublicTestnet({
      url: DEVNET_RPC,
      scripts: DEVNET_SCRIPTS,
      fallbacks: ["http://127.0.0.1:8114"],
    });
  }
  return new ccc.ClientPublicTestnet({ url: TESTNET_RPC });
};

export const buildSigner = (
  client: ccc.Client,
  network: Network = "devnet",
): ccc.SignerCkbPrivateKey => {
  const name = KEY_VAR[network];
  const key = process.env[name];
  if (!key || /^0x0+$/.test(key)) {
    throw new Error(`${name} is missing in .env (see .env.example)`);
  }
  return new ccc.SignerCkbPrivateKey(client, key);
};

/**
 * A second devnet key, used as the token holder in week 3 so that the
 * owner and the holder of an xUDT cell are different people.
 * `offckb accounts --show-private-keys`, account #1.
 */
export const buildHolderSigner = (
  client: ccc.Client,
): ccc.SignerCkbPrivateKey => {
  const key = process.env.DEVNET_HOLDER_KEY;
  if (!key) {
    throw new Error("DEVNET_HOLDER_KEY is missing in .env (see .env.example)");
  }
  return new ccc.SignerCkbPrivateKey(client, key);
};

export const explorerTx =(txHash: string) =>
  `https://testnet.explorer.nervos.org/transaction/${txHash}`;
