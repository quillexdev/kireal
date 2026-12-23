//! A sale into one pool.
use crate::failure::Failure;
use crate::step::swap_step;
use crate::ticks::{Edges, MAX_SQRT_PRICE, MIN_SQRT_PRICE, Net, Tick, next_boundary, tick_at_sqrt_price, ticks_below};
use crate::u256::{ONE, Q96, U256, ZERO, add, mul_div, mul_shift, sub, wide};

/// What a sale changes in a pool.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct State {
    pub price: U256,
    pub tick: i32,
    pub liquidity: u128,
}

/// One pool in the direction of a sale, with the ticks in that direction only.
#[derive(Clone, Debug)]
pub struct Pool {
    /// True when the token being sold is token0, so that the price falls.
    pub down: bool,
    pub start: State,
    /// The whole swap fee in hundredths of a basis point.
    pub fee: u64,
    pub spacing: i32,
    pub ticks: Vec<Tick>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Sale {
    /// What went in, with the fee.
    pub used: U256,
    pub out: U256,
    pub state: State,
}

fn cross(liquidity: u128, net: Net, down: bool) -> Result<u128, Failure> {
    let have = wide(liquidity);
    // Downwards, a tick undoes what it does upwards.
    let next = if net.negative == down {
        add(have, net.size)
    } else {
        sub(have, net.size)
    };
    match next {
        Ok(value) => value.as_u128().ok_or(Failure::BadLiquidity),
        Err(_) => Err(Failure::BadLiquidity),
    }
}

/// Sells `amount`, or as much of it as the pool can absorb.
pub fn sell(pool: &Pool, start: State, amount: U256, edges: &mut Edges) -> Result<Sale, Failure> {
    let limit = if pool.down {
        add(MIN_SQRT_PRICE, ONE)?
    } else {
        sub(MAX_SQRT_PRICE, ONE)?
    };
    let State {
        mut price,
        mut tick,
        mut liquidity,
    } = start;
    let mut left = amount;
    let mut out = ZERO;
    let mut below = ticks_below(&pool.ticks, tick);
    while !left.is_zero() && price != limit {
        let boundary = next_boundary(&pool.ticks, below, tick, pool.spacing, pool.down, edges)?;
        let target = if pool.down {
            boundary.price.max(limit)
        } else {
            boundary.price.min(limit)
        };
        let step = swap_step(price, target, liquidity, left, pool.fee)?;
        left = sub(sub(left, step.amount_in)?, step.fee)?;
        out = add(out, step.amount_out)?;
        if step.next == boundary.price {
            if let Some(net) = boundary.net {
                liquidity = cross(liquidity, net, pool.down)?;
                below = if pool.down { below - 1 } else { below + 1 };
            }
            tick = if pool.down { boundary.tick - 1 } else { boundary.tick };
        } else if step.next != price {
            tick = tick_at_sqrt_price(step.next)?;
        }
        price = step.next;
    }
    Ok(Sale {
        used: sub(amount, left)?,
        out,
        state: State { price, tick, liquidity },
    })
}

/// The value of `amount` at a pool's price, rounded down, before fees.
pub fn spot_value(price: U256, down: bool, amount: U256) -> Result<U256, Failure> {
    if down {
        return mul_shift(mul_shift(amount, price, 96, false)?, price, 96, false);
    }
    mul_div(mul_div(amount, Q96, price)?, Q96, price)
}
