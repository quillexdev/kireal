//! A launch curve with virtual reserves: `x` ETH and `y` tokens. `k` is x0 * y0 and never changes.
use crate::failure::Failure;
use crate::u256::{U256, add, div, div_up, mul_div_up, small, sub};

const BPS: U256 = small(10_000);

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Curve {
    pub x: U256,
    pub y: U256,
    pub k: U256,
    pub fee_bps: U256,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Trade {
    pub x: U256,
    pub y: U256,
    pub fee: U256,
    pub out: U256,
}

/// Buys with `eth`, fee included.
pub fn curve_buy(curve: Curve, eth: U256) -> Result<Trade, Failure> {
    if curve.fee_bps > BPS || curve.x.is_zero() {
        return Err(Failure::BadCurve);
    }
    let fee = mul_div_up(eth, curve.fee_bps, BPS)?;
    let x = add(curve.x, sub(eth, fee)?)?;
    let y = div_up(curve.k, x)?;
    if y > curve.y {
        return Err(Failure::BadCurve);
    }
    Ok(Trade {
        x,
        y,
        fee,
        out: sub(curve.y, y)?,
    })
}

/// Sells `tokens` back into the curve. `x0` is the virtual ETH that it started with.
pub fn curve_sell(curve: Curve, x0: U256, tokens: U256) -> Result<Trade, Failure> {
    if curve.fee_bps > BPS || x0.is_zero() {
        return Err(Failure::BadCurve);
    }
    let y = add(curve.y, tokens)?;
    if y > div(curve.k, x0)? {
        return Err(Failure::ExceedsCirculating);
    }
    let x = div_up(curve.k, y)?;
    if x > curve.x {
        return Err(Failure::BadCurve);
    }
    let gross = sub(curve.x, x)?;
    let fee = mul_div_up(gross, curve.fee_bps, BPS)?;
    Ok(Trade {
        x,
        y,
        fee,
        out: sub(gross, fee)?,
    })
}
