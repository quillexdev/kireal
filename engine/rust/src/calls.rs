//! Runs single formulas from text, so that tests can compare them with the other engine and with KirealMath. A line has
//! a formula's name and its arguments, such as "mulDiv 7 3 2". Names, types and results are those of KirealMath.
use crate::amounts::{amount0_delta, amount1_delta, next_sqrt_price_from_input};
use crate::curve::{Curve, Trade, curve_buy, curve_sell};
use crate::failure::Failure;
use crate::step::swap_step;
use crate::ticks::{sqrt_price_at_tick, tick_at_sqrt_price};
use crate::u256::{MAX, MAX_U160, U256, mul_div, mul_div_up, parse_decimal, small, wide, write_decimal};
use crate::vesting::vested;

struct Arguments<'a> {
    words: &'a [&'a [u8]],
}

impl Arguments<'_> {
    fn up_to(&self, i: usize, max: U256) -> Result<U256, Failure> {
        match parse_decimal(self.words[i]) {
            Some(value) if value <= max => Ok(value),
            _ => Err(Failure::BadNumber),
        }
    }
    fn number(&self, i: usize) -> Result<U256, Failure> {
        self.up_to(i, MAX)
    }
    fn price(&self, i: usize) -> Result<U256, Failure> {
        self.up_to(i, MAX_U160)
    }
    fn liquidity(&self, i: usize) -> Result<u128, Failure> {
        self.up_to(i, wide(u128::MAX))?.as_u128().ok_or(Failure::BadNumber)
    }
    fn time(&self, i: usize) -> Result<u64, Failure> {
        Ok(self.up_to(i, small(u64::MAX))?.limbs[0])
    }
    fn fee(&self, i: usize) -> Result<u64, Failure> {
        Ok(self.up_to(i, small((1 << 24) - 1))?.limbs[0])
    }
    /// A signed 24-bit number.
    fn tick(&self, i: usize) -> Result<i32, Failure> {
        let text = self.words[i];
        if !text.starts_with(b"-") {
            return Ok(self.up_to(i, small((1 << 23) - 1))?.limbs[0] as i32);
        }
        match parse_decimal(&text[1..]) {
            Some(size) if !size.is_zero() && size <= small(1 << 23) => Ok(-(size.limbs[0] as i32)),
            _ => Err(Failure::BadNumber),
        }
    }
    fn flag(&self, i: usize) -> Result<bool, Failure> {
        match self.words[i] {
            b"true" => Ok(true),
            b"false" => Ok(false),
            _ => Err(Failure::BadNumber),
        }
    }
    /// The first four arguments of both curve formulas.
    fn curve(&self) -> Result<Curve, Failure> {
        Ok(Curve {
            x: self.number(0)?,
            y: self.number(1)?,
            k: self.number(2)?,
            fee_bps: self.number(3)?,
        })
    }
}

fn values(trade: Trade) -> Vec<U256> {
    vec![trade.x, trade.y, trade.fee, trade.out]
}

fn call(line: &[u8], out: &mut Vec<u8>) -> Result<(), Failure> {
    let words: Vec<&[u8]> = line.split(|&byte| byte == b' ').collect();
    let a = Arguments { words: &words[1..] };
    let results = match (words[0], a.words.len()) {
        (b"mulDiv", 3) => vec![mul_div(a.number(0)?, a.number(1)?, a.number(2)?)?],
        (b"mulDivUp", 3) => vec![mul_div_up(a.number(0)?, a.number(1)?, a.number(2)?)?],
        (b"sqrtPriceAtTick", 1) => vec![sqrt_price_at_tick(a.tick(0)?)?],
        (b"tickAtSqrtPrice", 1) => {
            let tick = tick_at_sqrt_price(a.price(0)?)?;
            if tick < 0 {
                out.push(b'-');
            }
            vec![small(tick.unsigned_abs() as u64)]
        }
        (b"amount0Delta", 4) => vec![amount0_delta(a.price(0)?, a.price(1)?, a.liquidity(2)?, a.flag(3)?)?],
        (b"amount1Delta", 4) => vec![amount1_delta(a.price(0)?, a.price(1)?, a.liquidity(2)?, a.flag(3)?)?],
        (b"nextSqrtPriceFromInput", 4) => {
            vec![next_sqrt_price_from_input(
                a.price(0)?,
                a.liquidity(1)?,
                a.number(2)?,
                a.flag(3)?,
            )?]
        }
        (b"swapStep", 5) => {
            let step = swap_step(a.price(0)?, a.price(1)?, a.liquidity(2)?, a.number(3)?, a.fee(4)?)?;
            vec![step.next, step.amount_in, step.amount_out, step.fee]
        }
        (b"curveBuy", 5) => values(curve_buy(a.curve()?, a.number(4)?)?),
        (b"curveSell", 6) => values(curve_sell(a.curve()?, a.number(4)?, a.number(5)?)?),
        (b"vested", 5) => vec![vested(a.number(0)?, a.time(1)?, a.time(2)?, a.time(3)?, a.time(4)?)?],
        _ => return Err(Failure::BadLine),
    };
    for i in 0..results.len() {
        if i > 0 {
            out.push(b' ');
        }
        write_decimal(results[i], out);
    }
    Ok(())
}

/// One line of results for each line of `text`, or the code of a refusal.
pub fn run_calls(text: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    for line in text.split(|&byte| byte == b'\n') {
        if line.is_empty() {
            continue;
        }
        if let Err(failure) = call(line, &mut out) {
            out.extend_from_slice(failure.code().as_bytes());
        }
        out.push(b'\n');
    }
    out
}
