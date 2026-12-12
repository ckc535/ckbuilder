//! hash-lock, Rust version of contracts/hash-lock (week 5, ckb-js-vm).
//!
//!   script args = blake2b-256(secret), 32 bytes (no ckb_js_vm prefix here:
//!                 this binary IS the script, code_hash = hash of this file)
//!   witness of the FIRST input of this lock's group: WitnessArgs.lock = secret
//!
//! Same rules and same exit codes as the JS version:
//!   0 open, 10 args wrong length, 11 no witness / empty lock field, 12 wrong secret

#![no_std]
#![no_main]

use blake2b_ref::Blake2bBuilder;

use alloc::{vec, vec::Vec};
use ckb_std::{
    ckb_constants::Source,
    ckb_types::{packed::{ScriptReader, WitnessArgsReader}, prelude::*},
    debug, default_alloc,
    error::SysError,
    syscalls,
};

ckb_std::entry!(program_entry);
default_alloc!();

const ERR_BAD_ARGS: i8 = 10;
const ERR_NO_WITNESS: i8 = 11;
const ERR_WRONG_SECRET: i8 = 12;

fn blake2b_256(data: &[u8]) -> [u8; 32] {
    let mut out = [0u8; 32];
    let mut h = Blake2bBuilder::new(32)
        .personal(b"ckb-default-hash")
        .build();
    h.update(data);
    h.finalize(&mut out);
    out
}

/// Call a load_* syscall, growing the buffer if the data is bigger than 256 bytes.
///
/// ckb-std's `high_level::load_script` / `load_witness_args` would be shorter,
/// but they wrap the data in `bytes::Bytes`, whose refcount needs atomic
/// instructions. CKB-VM has none, and rustc 1.95 refuses to compile it with
/// `-a`. Reading into a Vec and parsing with a molecule *Reader* avoids that.
fn load(f: impl Fn(&mut [u8]) -> Result<usize, SysError>) -> Result<Vec<u8>, SysError> {
    let mut buf = vec![0u8; 256];
    match f(&mut buf) {
        Ok(len) => {
            buf.truncate(len);
            Ok(buf)
        }
        Err(SysError::LengthNotEnough(len)) => {
            buf.resize(len, 0);
            f(&mut buf)?;
            Ok(buf)
        }
        Err(e) => Err(e),
    }
}

fn main() -> Result<(), i8> {
    let raw = load(|b| syscalls::load_script(b, 0)).map_err(|_| ERR_BAD_ARGS)?;
    let script = ScriptReader::from_slice(&raw).map_err(|_| ERR_BAD_ARGS)?;
    let args = script.args().raw_data();
    if args.len() != 32 {
        return Err(ERR_BAD_ARGS);
    }

    // witness at GROUP index 0, parsed as WitnessArgs (fails if missing or not a WitnessArgs)
    let raw = load(|b| syscalls::load_witness(b, 0, 0, Source::GroupInput))
        .map_err(|_| ERR_NO_WITNESS)?;
    let witness = WitnessArgsReader::from_slice(&raw).map_err(|_| ERR_NO_WITNESS)?;
    let secret = match witness.lock().to_opt() {
        Some(b) => b.raw_data(),
        None => return Err(ERR_NO_WITNESS),
    };
    if secret.is_empty() {
        return Err(ERR_NO_WITNESS);
    }

    let ok = blake2b_256(secret)[..] == args[..];
    debug!("hash-lock-rs: secret {} bytes, match {}", secret.len(), ok);
    if ok {
        Ok(())
    } else {
        Err(ERR_WRONG_SECRET)
    }
}

pub fn program_entry() -> i8 {
    match main() {
        Ok(()) => 0,
        Err(code) => code,
    }
}
