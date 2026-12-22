//! One exact-input step inside a single price range.
use crate::amounts::{amount0_delta, amount1_delta, next_sqrt_price_from_input};
use crate::failure::Failure;
use crate::u256::{MAX_I256, U256, mul_div, mul_div_up, small, sub};

pub const PIPS: u64 = 1_000_000;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Step {
    pub next: U256,
    pub amount_in: U256,
    pub amount_out: U256,
    pub fee: U256,
}

pub fn swap_step(price: U256, target: U256, liquidity: u128, remaining: U256, fee_pips: u64) -> Result<Step, Failure> {
    if remaining > MAX_I256 {
        return Err(Failure::Overflow);
    }
    if fee_pips >= PIPS {
        return Err(Failure::BadNumber);
    }
    let down = price >= target;
    let less_fee = mul_div(remaining, small(PIPS - fee_pips), small(PIPS))?;
    let to_target = if down {
        amount0_delta(target, price, liquidity, true)?
    } else {
        amount1_delta(price, target, liquidity, true)?
    };
    let (next, amount_in, fee) = if less_fee >= to_target {
        (
            target,
            to_target,
            mul_div_up(to_target, small(fee_pips), small(PIPS - fee_pips))?,
        )
    } else {
        (
            next_sqrt_price_from_input(price, liquidity, less_fee, down)?,
            less_fee,
            sub(remaining, less_fee)?,
        )
    };
    let amount_out = if down {
        amount1_delta(next, price, liquidity, false)?
    } else {
        amount0_delta(price, next, liquidity, false)?
    };
    Ok(Step {
        next,
        amount_in,
        amount_out,
        fee,
    })
}
