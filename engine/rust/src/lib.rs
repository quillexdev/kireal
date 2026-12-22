//! Kireal's second engine. It reads the same snapshot as `packages/engine` and has to write the same bytes.
//! `docs/04-FINANCIAL-ENGINE.md` defines every number, and `docs/05-RATTLE-ENGINE.md` what this program may do.
//!
//! The code keeps to plain loops, arrays, `Vec` and structs, so that Rattle's compiler can build the same files.
#![forbid(unsafe_code)]
#![allow(clippy::needless_range_loop)] // The indexes are the arithmetic. Iterators would hide them.

pub mod amounts;
pub mod calls;
pub mod curve;
pub mod failure;
pub mod keccak;
pub mod report;
pub mod route;
pub mod snapshot;
pub mod step;
pub mod swap;
pub mod ticks;
pub mod u256;
pub mod vesting;
