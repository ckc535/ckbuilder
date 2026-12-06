import * as bindings from "@ckb-js-std/bindings";

/**
 * hash-lock: a LOCK script that opens for whoever knows a secret.
 *
 *   script args (after ckb_js_vm's 35-byte prefix) = blake2b-256(secret), 32 bytes
 *   witness of the FIRST input of this lock's group: WitnessArgs.lock = secret
 *
 * The lock runs once for its whole group (every input with this exact lock),
 * so one secret opens all of them. The witness is read by GROUP index, not
 * by the input's position in the transaction.
 *
 * What this lock does NOT do: it never looks at the outputs, and nothing is
 * signed. Once the secret is in a witness on chain, anyone can reuse it.
 * (tests/devnet/hash-lock.test.ts shows exactly that.)
 *
 * Only `bindings` is imported, and the two molecule tables are read by hand:
 * importing @ckb-js-std/core made the bytecode 29 KB, this is about 2 KB,
 * and on chain every byte of code is 1 CKB.
 */

const ERR_BAD_ARGS = 10;
const ERR_NO_WITNESS = 11;
const ERR_WRONG_SECRET = 12;

const PREFIX = 35; // ckb_js_vm args: 2 flag bytes + code_hash (32) + hash_type (1)

const u32 = (b: Uint8Array, at: number): number =>
  b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] * 0x1000000);

/** field i of a molecule table, as raw bytes */
function field(table: Uint8Array, i: number): Uint8Array {
  const total = u32(table, 0);
  const count = u32(table, 4) / 4 - 1;
  const start = u32(table, 4 + 4 * i);
  const end = i + 1 < count ? u32(table, 8 + 4 * i) : total;
  return table.slice(start, end);
}

/** molecule Bytes = 4-byte length + bytes */
const bytesOf = (f: Uint8Array): Uint8Array => f.slice(4, 4 + u32(f, 0));

function equal(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function main(): number {
  // Script { code_hash, hash_type, args }: args is field 2
  const args = bytesOf(field(new Uint8Array(bindings.loadScript()), 2));
  if (args.length !== PREFIX + 32) return ERR_BAD_ARGS;
  const expected = args.slice(PREFIX);

  // WitnessArgs { lock, input_type, output_type }: lock is field 0, BytesOpt
  let lock: Uint8Array;
  try {
    const witness = new Uint8Array(
      bindings.loadWitness(0, bindings.SOURCE_GROUP_INPUT),
    );
    if (witness.length < 16 || u32(witness, 0) !== witness.length)
      return ERR_NO_WITNESS;
    lock = field(witness, 0);
  } catch (e) {
    return ERR_NO_WITNESS; // no witness at group index 0
  }
  if (lock.length === 0) return ERR_NO_WITNESS; // BytesOpt None
  const secret = bytesOf(lock);
  if (secret.length === 0) return ERR_NO_WITNESS;

  const hasher = new bindings.Blake2b("ckb-default-hash");
  hasher.update(
    secret.buffer.slice(secret.byteOffset, secret.byteOffset + secret.length),
  );
  const got = new Uint8Array(hasher.finalize());

  const ok = equal(got, expected);
  bindings.debug(`hash-lock: secret ${secret.length} bytes, match ${ok}`);
  return ok ? 0 : ERR_WRONG_SECRET;
}

bindings.exit(main());
