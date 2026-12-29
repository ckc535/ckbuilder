//! simple-udt: my own minimal fungible token type script (week 7).
//!
//! Same rules as sUDT (RFC 0025), the base that xUDT (RFC 0052) extends:
//!
//!   type args = owner lock hash, 32 bytes. It is the token's id.
//!   cell data = amount as u128 little-endian in the first 16 bytes
//!               (more bytes after that are allowed and ignored)
//!
//!   owner mode: some INPUT of the tx has a lock whose hash == args
//!               -> anything goes: mint, burn, move
//!   otherwise:  sum(amounts of this group's outputs)
//!                 <= sum(amounts of this group's inputs)
//!               -> move and burn only
//!
//! The script runs once per group: every input and output with this exact
//! type script (one token). Other tokens in the same tx are other groups.
//!
//! Exit codes:
//!   0  ok
//!   20 args is not 32 bytes
//!   21 a cell of this token has less than 16 bytes of data
//!   22 the sum of amounts overflows u128
//!   23 outputs hold more tokens than inputs, and the owner is not here

#![no_std]
#![no_main]

use ckb_std::{ckb_constants::Source, error::SysError, syscalls};

ckb_std::entry!(program_entry);

/// ckb-std links `alloc`, so there must be an allocator; nothing here uses it.
#[cfg(not(feature = "trace"))]
struct NoHeap;
#[cfg(not(feature = "trace"))]
unsafe impl core::alloc::GlobalAlloc for NoHeap {
    unsafe fn alloc(&self, _: core::alloc::Layout) -> *mut u8 {
        core::ptr::null_mut()
    }
    unsafe fn dealloc(&self, _: *mut u8, _: core::alloc::Layout) {}
}
#[cfg(not(feature = "trace"))]
#[global_allocator]
static HEAP: NoHeap = NoHeap;

// Week 8 (Class 5, debugging): `--features trace` builds dist/simple-udt-trace-rs,
// which prints what it sees through the debug syscall. ckb-debugger and
// ckb-testtool show those lines; a node only logs them. format! needs a
// heap, so this build uses ckb-std's allocator instead of NoHeap.
#[cfg(feature = "trace")]
ckb_std::default_alloc!();

macro_rules! trace {
    ($($t:tt)*) => {
        #[cfg(feature = "trace")]
        ckb_std::syscalls::debug(alloc::format!($($t)*));
    };
}

const ERR_BAD_ARGS: i8 = 20;
const ERR_BAD_DATA: i8 = 21;
#[cfg_attr(feature = "wrapping-sum", allow(dead_code))]
const ERR_OVERFLOW: i8 = 22;
const ERR_MINT_WITHOUT_OWNER: i8 = 23;

fn u32_at(b: &[u8], at: usize) -> usize {
    u32::from_le_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]]) as usize
}

/// args of the running script, which must be exactly 32 bytes
fn owner_hash() -> Result<[u8; 32], i8> {
    // Script { code_hash, hash_type, args }: header 16 bytes, args = field 2
    let mut s = [0u8; 128];
    let len = syscalls::load_script(&mut s, 0).map_err(|_| ERR_BAD_ARGS)?;
    let at = u32_at(&s, 12);
    if at + 4 > len || u32_at(&s, at) != 32 || at + 36 != len {
        return Err(ERR_BAD_ARGS);
    }
    let mut h = [0u8; 32];
    h.copy_from_slice(&s[at + 4..at + 36]);
    Ok(h)
}

/// Is there an input (any input, not only this group) locked by the owner?
fn owner_is_here(owner: &[u8; 32]) -> bool {
    let mut hash = [0u8; 32];
    for i in 0.. {
        match syscalls::load_cell_by_field(
            &mut hash,
            0,
            i,
            Source::Input,
            ckb_std::ckb_constants::CellField::LockHash,
        ) {
            Ok(_) if &hash == owner => return true,
            Ok(_) => {}
            Err(_) => return false, // IndexOutOfBound: no more inputs
        }
    }
    false
}

/// Week 8: `--features wrapping-sum` builds the week-7 bug on purpose
/// (dist/simple-udt-v1-rs): MAX + 2 wraps to 1, so case 12b mints 2^128
/// tokens. It is the "v1" that the Type ID deployment upgrades to the
/// normal build ("v2", dist/simple-udt-rs).
#[cfg(feature = "wrapping-sum")]
fn add(a: u128, b: u128) -> Result<u128, i8> {
    Ok(a.wrapping_add(b))
}
#[cfg(not(feature = "wrapping-sum"))]
fn add(a: u128, b: u128) -> Result<u128, i8> {
    a.checked_add(b).ok_or(ERR_OVERFLOW)
}

/// Sum of the amounts of every cell of this group on one side of the tx.
fn sum(source: Source) -> Result<u128, i8> {
    let mut total: u128 = 0;
    let mut amount = [0u8; 16];
    for i in 0.. {
        // only the first 16 bytes are copied; `len` is the full data length
        let len = match syscalls::load_cell_data(&mut amount, 0, i, source) {
            Ok(n) | Err(SysError::LengthNotEnough(n)) => n,
            Err(SysError::IndexOutOfBound) => break,
            Err(_) => return Err(ERR_BAD_DATA),
        };
        if len < 16 {
            return Err(ERR_BAD_DATA);
        }
        trace!("{:?}[{}] amount {}", source, i, u128::from_le_bytes(amount));
        total = add(total, u128::from_le_bytes(amount)).map_err(|e| {
            trace!("{:?}: sum overflows u128 at cell {}", source, i);
            e
        })?;
    }
    Ok(total)
}

fn main() -> Result<(), i8> {
    let owner = owner_hash()?;
    if owner_is_here(&owner) {
        trace!("owner mode: an input has lock hash == args");
        return Ok(());
    }
    let inputs = sum(Source::GroupInput)?;
    let outputs = sum(Source::GroupOutput)?;
    trace!("inputs {} outputs {}", inputs, outputs);
    if outputs > inputs {
        return Err(ERR_MINT_WITHOUT_OWNER);
    }
    Ok(())
}

pub fn program_entry() -> i8 {
    match main() {
        Ok(()) => 0,
        Err(code) => code,
    }
}
