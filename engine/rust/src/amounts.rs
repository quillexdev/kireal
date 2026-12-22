//! Amounts between two prices, and the price after an amount.
use crate::failure::Failure;
use crate::u256::{MAX_U160, Q96, U256, add, div, div_up, mul_div, mul_div_up, mul_shift, sub, times_q96, wide};

/// The amount of token0 between two prices.
pub fn amount0_delta(a: U256, b: U256, liquidity: u128, up: bool) -> Result<U256, Failure> {
    let (lower, upper) = if a > b { (b, a) } else { (a, b) };
    if lower.is_zero() {
        return Err(Failure::BadPrice);
    }
    let numerator = times_q96(liquidity);
    let difference = sub(upper, lower)?;
    if up {
        div_up(mul_div_up(numerator, difference, upper)?, lower)
    } else {
        div(mul_div(numerator, difference, upper)?, lower)
    }
}

/// The amount of token1 between two prices.
pub fn amount1_delta(a: U256, b: U256, liquidity: u128, up: bool) -> Result<U256, Failure> {
    let difference = if a > b { sub(a, b)? } else { sub(b, a)? };
    mul_shift(wide(liquidity), difference, 96, up)
}

/// The price after `amount` goes in, without a fee. It rounds against the seller in both directions.
pub fn next_sqrt_price_from_input(price: U256, liquidity: u128, amount: U256, down: bool) -> Result<U256, Failure> {
    if price.is_zero() || liquidity == 0 {
        return Err(Failure::BadPrice);
    }
    if !down {
        let next = add(price, mul_div(amount, Q96, wide(liquidity))?)?;
        return if next <= MAX_U160 {
            Ok(next)
        } else {
            Err(Failure::Overflow)
        };
    }
    if amount.is_zero() {
        return Ok(price);
    }
    let numerator = times_q96(liquidity);
    // The two forms round differently, and Uniswap picks one by overflow. Both have to stay.
    if let Ok(product) = mul_shift(amount, price, 0, false)
        && let Ok(denominator) = add(numerator, product)
    {
        return mul_div_up(numerator, price, denominator);
    }
    div_up(numerator, add(div(numerator, price)?, amount)?)
}
