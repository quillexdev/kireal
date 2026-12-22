//! A linear schedule with a cliff. Times are Unix seconds.
use crate::failure::Failure;
use crate::u256::{U256, ZERO, mul_div, small};

/// How much of `total` has vested at time `t`.
pub fn vested(total: U256, start: u64, cliff: u64, duration: u64, t: u64) -> Result<U256, Failure> {
    if t < cliff || t < start {
        return Ok(ZERO);
    }
    let elapsed = t - start;
    if elapsed >= duration {
        return Ok(total);
    }
    mul_div(total, small(elapsed), small(duration))
}
