//! Ticks, their prices, and where Uniswap makes a swap stop.
use crate::failure::Failure;
use crate::u256::{MAX, U256, add, div, mul_shift, small, wide};
use std::collections::BTreeMap;

pub const MIN_TICK: i32 = -887_272;
pub const MAX_TICK: i32 = 887_272;
pub const MIN_SQRT_PRICE: U256 = small(4_295_128_739);
pub const MAX_SQRT_PRICE: U256 = U256 {
    limbs: [0x5d95_1d52_6398_8d26, 0xefd1_fc6a_5064_8849, 0xfffd_8963, 0],
};

/// 2^128 / 1.0001^(2^i / 2), as in Uniswap's TickMath.
const FACTORS: [u128; 20] = [
    0xfffcb933bd6fad37aa2d162d1a594001,
    0xfff97272373d413259a46990580e213a,
    0xfff2e50f5f656932ef12357cf3c7fdcc,
    0xffe5caca7e10e4e61c3624eaa0941cd0,
    0xffcb9843d60f6159c9db58835c926644,
    0xff973b41fa98c081472e6896dfb254c0,
    0xff2ea16466c96a3843ec78b326b52861,
    0xfe5dee046a99a2a811c461f1969c3053,
    0xfcbe86c7900a88aedcffc83b479aa3a4,
    0xf987a7253ac413176f2b074cf7815e54,
    0xf3392b0822b70005940c7a398e4b70f3,
    0xe7159475a2c29b7443b29c7fa6e889d9,
    0xd097f3bdfd2022b8845ad8f792aa5825,
    0xa9f746462d870fdf8a65dc1f90e061e5,
    0x70d869a156d2a1b890bb3df62baf32f7,
    0x31be135f97d08fd981231505542fcfa6,
    0x9aa508b5b7a84e1c677de54f3e99bc9,
    0x5d6af8dedb81196699c329225ee604,
    0x2216e584f5fa1ea926041bedfe98,
    0x48a170391f7dc42444e8fa2,
];

pub fn sqrt_price_at_tick(tick: i32) -> Result<U256, Failure> {
    let size = tick.unsigned_abs();
    if size > MAX_TICK as u32 {
        return Err(Failure::BadTick);
    }
    let mut price = U256 { limbs: [0, 0, 1, 0] }; // 1 with 128 fractional bits
    for (i, &factor) in FACTORS.iter().enumerate() {
        if size >> i & 1 == 1 {
            price = mul_shift(price, wide(factor), 128, false)?;
        }
    }
    if tick > 0 {
        price = div(MAX, price)?;
    }
    // Prices keep 96 fractional bits, rounded up.
    mul_shift(price, small(1), 32, true)
}

/// The greatest tick whose price is at most `price`. Same result as Uniswap's logarithm.
pub fn tick_at_sqrt_price(price: U256) -> Result<i32, Failure> {
    if price < MIN_SQRT_PRICE || price >= MAX_SQRT_PRICE {
        return Err(Failure::BadPrice);
    }
    let mut low = MIN_TICK;
    let mut high = MAX_TICK - 1;
    while low < high {
        let middle = high - (high - low) / 2;
        if sqrt_price_at_tick(middle)? <= price {
            low = middle;
        } else {
            high = middle - 1;
        }
    }
    Ok(low)
}

/// How a crossed tick changes a pool's liquidity when the price rises. The size can need 129 bits.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Net {
    pub negative: bool,
    pub size: U256,
}

/// An initialized tick and its price.
#[derive(Clone, Copy, Debug)]
pub struct Tick {
    pub tick: i32,
    pub price: U256,
    pub net: Net,
}

/// Where the next step ends.
#[derive(Clone, Copy, Debug)]
pub struct Boundary {
    pub tick: i32,
    pub price: U256,
    /// What crossing it does to the liquidity. Nothing, if no position starts or ends there.
    pub net: Option<Net>,
}

/// Prices at the edges of tick words. A full sale passes the same edges many times.
#[derive(Default)]
pub struct Edges {
    known: BTreeMap<i32, U256>,
}

impl Edges {
    fn price(&mut self, tick: i32) -> Result<U256, Failure> {
        if let Some(&price) = self.known.get(&tick) {
            return Ok(price);
        }
        let price = sqrt_price_at_tick(tick)?;
        self.known.insert(tick, price);
        Ok(price)
    }
}

/// Uniswap looks for an initialized tick inside one word of 256 tick spacings, and stops at the edge of that word when
/// there is none. Every stop rounds, so the empty ones matter too. `ticks` ascends.
pub fn next_boundary(
    ticks: &[Tick],
    tick: i32,
    spacing: i32,
    down: bool,
    edges: &mut Edges,
) -> Result<Boundary, Failure> {
    // `div_euclid` rounds down here, also for negative ticks. Upwards, the search starts one spacing further.
    let from = tick.div_euclid(spacing) + if down { 0 } else { 1 };
    let word = from.div_euclid(256);
    let position = from * spacing;
    let mut low = 0;
    let mut high = ticks.len();
    while low < high {
        let middle = low + (high - low) / 2;
        let passed = if down {
            ticks[middle].tick <= position
        } else {
            ticks[middle].tick < position
        };
        if passed {
            low = middle + 1;
        } else {
            high = middle;
        }
    }
    let index = if down { low.checked_sub(1) } else { Some(low) };
    if let Some(i) = index
        && i < ticks.len()
        && ticks[i].tick.div_euclid(spacing).div_euclid(256) == word
    {
        return Ok(Boundary {
            tick: ticks[i].tick,
            price: ticks[i].price,
            net: Some(ticks[i].net),
        });
    }
    let edge = if down { word * 256 } else { word * 256 + 255 } * spacing;
    let tick = edge.clamp(MIN_TICK, MAX_TICK);
    Ok(Boundary {
        tick,
        price: edges.price(tick)?,
        net: None,
    })
}
