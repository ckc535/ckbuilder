//! hash-lock-lean: same lock, same exit codes as rust/contracts/hash-lock,
//! written to make the binary small (week 6 size experiment).
//!
//! - no heap: no allocator in the binary
//! - no molecule crate: Script and WitnessArgs are read by hand, like the
//!   JS version (contracts/hash-lock) does
//! - the secret is never copied whole: it is fed to blake2b 256 bytes at a
//!   time, reading the witness with an offset, so any secret length works

#![no_std]
#![no_main]

use blake2b_ref::Blake2bBuilder;
use ckb_std::{ckb_constants::Source, error::SysError, syscalls};

ckb_std::entry!(program_entry);

/// ckb-std links the `alloc` crate, so the linker wants SOME allocator.
/// This one never hands out memory: nothing here allocates, and if
/// something did, the script would fail instead of growing a heap.
struct NoHeap;
unsafe impl core::alloc::GlobalAlloc for NoHeap {
    unsafe fn alloc(&self, _: core::alloc::Layout) -> *mut u8 {
        core::ptr::null_mut()
    }
    unsafe fn dealloc(&self, _: *mut u8, _: core::alloc::Layout) {}
}
#[global_allocator]
static HEAP: NoHeap = NoHeap;

const ERR_BAD_ARGS: i8 = 10;
const ERR_NO_WITNESS: i8 = 11;
const ERR_WRONG_SECRET: i8 = 12;

fn u32_at(b: &[u8], at: usize) -> usize {
    u32::from_le_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]]) as usize
}

/// Read the witness of group input 0 from `offset` into `buf`.
/// Returns how many bytes the witness has from `offset` to its end.
fn witness_from(buf: &mut [u8], offset: usize) -> Result<usize, SysError> {
    match syscalls::load_witness(buf, offset, 0, Source::GroupInput) {
        Ok(n) | Err(SysError::LengthNotEnough(n)) => Ok(n),
        Err(e) => Err(e),
    }
}

fn main() -> Result<(), i8> {
    // Script { code_hash, hash_type, args }: header 16 bytes, args = field 2
    let mut s = [0u8; 128];
    let len = match syscalls::load_script(&mut s, 0) {
        Ok(n) => n,
        Err(_) => return Err(ERR_BAD_ARGS), // > 128 bytes: args cannot be 32
    };
    let args_at = u32_at(&s, 12);
    if args_at + 4 > len || u32_at(&s, args_at) != 32 || args_at + 36 != len {
        return Err(ERR_BAD_ARGS);
    }
    let expected = &s[args_at + 4..args_at + 36];

    // WitnessArgs { lock, input_type, output_type }: 16-byte header
    let mut buf = [0u8; 256];
    let total = witness_from(&mut buf, 0).map_err(|_| ERR_NO_WITNESS)?;
    if total < 16 || u32_at(&buf, 0) != total {
        return Err(ERR_NO_WITNESS);
    }
    let (lock_start, lock_end) = (u32_at(&buf, 4), u32_at(&buf, 8));
    if lock_start != 16 || lock_end < lock_start || lock_end > total {
        return Err(ERR_NO_WITNESS);
    }
    if lock_end - lock_start < 4 {
        return Err(ERR_NO_WITNESS); // BytesOpt None
    }
    // lock = Bytes: 4-byte length + the secret
    let n = witness_from(&mut buf[..4], lock_start).map_err(|_| ERR_NO_WITNESS)?;
    let secret_len = if n >= 4 { u32_at(&buf, 0) } else { 0 };
    if secret_len == 0 || secret_len + 4 != lock_end - lock_start {
        return Err(ERR_NO_WITNESS);
    }

    let mut h = Blake2bBuilder::new(32).personal(b"ckb-default-hash").build();
    let mut at = lock_start + 4;
    let end = at + secret_len;
    while at < end {
        let chunk = core::cmp::min(buf.len(), end - at);
        witness_from(&mut buf[..chunk], at).map_err(|_| ERR_NO_WITNESS)?;
        h.update(&buf[..chunk]);
        at += chunk;
    }
    let mut got = [0u8; 32];
    h.finalize(&mut got);

    if got[..] == expected[..] {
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
