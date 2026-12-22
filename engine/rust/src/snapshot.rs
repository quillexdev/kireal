//! Reads a `kireal-snapshot,1` file. The order of the checks is part of the format: for the same damaged file, both
//! engines have to give the same code.
use crate::failure::Failure;
use crate::step::PIPS;
use crate::swap::{Pool, State};
use crate::ticks::{MAX_SQRT_PRICE, MAX_TICK, MIN_SQRT_PRICE, Net, Tick, sqrt_price_at_tick};
use crate::u256::{U256, ZERO, add, parse_decimal, small, sub};

/// Sale sizes in basis points of the sellable supply.
pub const SIZES: [u64; 8] = [10, 50, 100, 500, 1_000, 2_500, 5_000, 10_000];
pub const MAX_POOLS: usize = 8;
pub const MAX_TICKS: u64 = 20_000;

/// A pool whose hook can change a swap. It carries what Uniswap's quoter answered for each size.
#[derive(Clone, Debug)]
pub struct HookedPool {
    pub down: bool,
    pub price: U256,
    pub quotes: [Option<U256>; SIZES.len()],
}

/// The part of a snapshot that a report depends on.
#[derive(Clone, Debug)]
pub struct Snapshot {
    /// The supply that is neither burned, in a pool, nor locked.
    pub sellable: U256,
    pub pools: Vec<Pool>,
    pub hooked: Vec<HookedPool>,
}

/// Goes through the lines of a file. `text` is without the last line feed.
struct Lines<'a> {
    text: &'a [u8],
    at: usize,
}

impl<'a> Lines<'a> {
    fn finished(&self) -> bool {
        self.at > self.text.len()
    }
    fn peek(&self) -> Option<&'a [u8]> {
        if self.finished() {
            return None;
        }
        let mut end = self.at;
        while end < self.text.len() && self.text[end] != b'\n' {
            end += 1;
        }
        Some(&self.text[self.at..end])
    }
    fn take(&mut self) -> Option<&'a [u8]> {
        let line = self.peek()?;
        self.at += line.len() + 1;
        Some(line)
    }
    /// Whether the next line's first field is `name`.
    fn next_is(&self, name: &[u8]) -> bool {
        match self.peek() {
            Some(line) => line == name || (line.starts_with(name) && line[name.len()] == b','),
            None => false,
        }
    }
    /// The next line's fields after `name`.
    fn header<const N: usize>(&mut self, name: &[u8]) -> Result<[&'a [u8]; N], Failure> {
        if !self.next_is(name) {
            return Err(Failure::BadHeader);
        }
        match self.take() {
            Some(line) if line.len() > name.len() => split(&line[name.len() + 1..]).ok_or(Failure::BadHeader),
            _ => Err(Failure::BadHeader),
        }
    }
    /// All fields of the next line.
    fn row<const N: usize>(&mut self) -> Result<[&'a [u8]; N], Failure> {
        match self.take() {
            Some(line) => split(line).ok_or(Failure::BadLine),
            None => Err(Failure::BadLine),
        }
    }
}

/// Cuts a line at its commas, if that gives exactly N fields.
fn split<const N: usize>(line: &[u8]) -> Option<[&[u8]; N]> {
    let mut fields: [&[u8]; N] = [&[]; N];
    let mut count = 0;
    let mut from = 0;
    for at in 0..=line.len() {
        if at == line.len() || line[at] == b',' {
            if count == N {
                return None;
            }
            fields[count] = &line[from..at];
            count += 1;
            from = at + 1;
        }
    }
    if count == N { Some(fields) } else { None }
}

/// The file without its last line feed. A file has printable ASCII and line feeds only, and ends with a line feed.
fn decode(bytes: &[u8]) -> Result<&[u8], Failure> {
    let Some((b'\n', text)) = bytes.split_last() else {
        return Err(Failure::BadEncoding);
    };
    for &byte in text {
        if byte != b'\n' && !(0x20..=0x7e).contains(&byte) {
            return Err(Failure::BadEncoding);
        }
    }
    Ok(text)
}

fn number(text: &[u8]) -> Result<U256, Failure> {
    parse_decimal(text).ok_or(Failure::BadNumber)
}

/// A number that is at most `max`.
fn up_to(text: &[u8], max: u64) -> Result<u64, Failure> {
    let value = number(text)?;
    if value > small(max) {
        return Err(Failure::BadNumber);
    }
    Ok(value.limbs[0])
}

/// A number of at most 39 digits, with a minus sign when it is negative.
fn signed(text: &[u8]) -> Result<Net, Failure> {
    let negative = text.starts_with(b"-");
    let digits = if negative { &text[1..] } else { text };
    let size = number(digits)?;
    if digits.len() > 39 || (negative && size.is_zero()) {
        return Err(Failure::BadNumber);
    }
    Ok(Net { negative, size })
}

/// The number as a tick, or nothing when it is outside Uniswap's range.
fn as_tick(number: Net) -> Option<i32> {
    if number.size > small(MAX_TICK as u64) {
        return None;
    }
    let size = number.size.limbs[0] as i32;
    Some(if number.negative { -size } else { size })
}

/// Checks for "0x" and lowercase hexadecimal digits.
fn hex(text: &[u8], digits: usize) -> Result<(), Failure> {
    if text.len() != digits + 2 || !text.starts_with(b"0x") {
        return Err(Failure::BadAddress);
    }
    for &byte in &text[2..] {
        if !byte.is_ascii_digit() && !(b'a'..=b'f').contains(&byte) {
            return Err(Failure::BadAddress);
        }
    }
    Ok(())
}

/// True for `1`, when the token being sold is token0.
fn direction(text: &[u8]) -> Result<bool, Failure> {
    match text {
        b"0" => Ok(false),
        b"1" => Ok(true),
        _ => Err(Failure::BadLine),
    }
}

fn price_in_range(price: U256) -> Result<U256, Failure> {
    if price <= MIN_SQRT_PRICE || price >= MAX_SQRT_PRICE {
        return Err(Failure::BadPrice);
    }
    Ok(price)
}

pub fn parse(bytes: &[u8]) -> Result<Snapshot, Failure> {
    let mut lines = Lines {
        text: decode(bytes)?,
        at: 0,
    };
    let [version] = lines.header(b"kireal-snapshot")?;
    if version != b"1" {
        return Err(Failure::BadVersion);
    }
    let [chain] = lines.header(b"chain")?;
    number(chain)?;
    let [block, timestamp] = lines.header(b"block")?;
    number(block)?;
    number(timestamp)?;
    for name in [b"token", b"quote"] {
        let [address, decimals] = lines.header(name)?;
        hex(address, 40)?;
        up_to(decimals, 255)?;
    }
    let [supply] = lines.header(b"supply")?;
    let supply = number(supply)?;

    let mut rows = 0;
    let mut last: &[u8] = &[];
    let mut held = Some(ZERO); // nothing once the sum needs more than 256 bits
    while lines.next_is(b"x") {
        let [_, address, reason, amount] = lines.row()?;
        rows += 1;
        hex(address, 40)?;
        if address <= last {
            return Err(Failure::BadOrder);
        }
        last = address;
        if reason != b"burn" && reason != b"pool" && reason != b"lock" {
            return Err(Failure::BadLine);
        }
        let amount = number(amount)?;
        held = match held {
            Some(sum) => add(sum, amount).ok(),
            None => None,
        };
    }
    let sellable = match held {
        Some(sum) if sum <= supply => sub(supply, sum)?,
        _ => return Err(Failure::SupplyMismatch),
    };

    let mut pools = Vec::new();
    let mut last: (&[u8], &[u8]) = (&[], &[]);
    while lines.next_is(b"p") {
        let [_, kind, id, down, price, tick, liquidity, fee, spacing, count] = lines.row()?;
        rows += 1;
        if kind != b"v3" && kind != b"v4" {
            return Err(Failure::BadLine);
        }
        hex(id, if kind == b"v3" { 40 } else { 64 })?;
        if (kind, id) <= last {
            return Err(Failure::BadOrder);
        }
        last = (kind, id);
        let down = direction(down)?;
        let price = number(price)?;
        let tick = signed(tick)?;
        let liquidity = number(liquidity)?;
        let fee = number(fee)?;
        let spacing = up_to(spacing, 32_767)? as i32;
        let price = price_in_range(price)?;
        let (Some(tick), Some(liquidity)) = (as_tick(tick), liquidity.as_u128()) else {
            return Err(Failure::BadLine);
        };
        if spacing < 1 || fee >= small(PIPS) {
            return Err(Failure::BadLine);
        }
        let mut ticks: Vec<Tick> = Vec::new();
        for _ in 0..up_to(count, MAX_TICKS)? {
            let [name, at, net] = lines.row()?;
            if name != b"i" {
                return Err(Failure::BadLine);
            }
            rows += 1;
            let at = signed(at)?;
            let net = signed(net)?;
            let Some(at) = as_tick(at) else {
                return Err(Failure::BadOrder);
            };
            let ascends = match ticks.last() {
                Some(before) => at > before.tick,
                None => true,
            };
            // Only ticks in the direction of the sale belong here.
            if at % spacing != 0 || !ascends || down != (at <= tick) {
                return Err(Failure::BadOrder);
            }
            ticks.push(Tick {
                tick: at,
                price: sqrt_price_at_tick(at)?,
                net,
            });
        }
        pools.push(Pool {
            down,
            start: State { price, tick, liquidity },
            fee: fee.limbs[0],
            spacing,
            ticks,
        });
    }

    let mut hooked = Vec::new();
    let mut last: &[u8] = &[];
    while lines.next_is(b"h") {
        let [_, id, down, price, count] = lines.row()?;
        rows += 1;
        hex(id, 64)?;
        if id <= last {
            return Err(Failure::BadOrder);
        }
        last = id;
        let down = direction(down)?;
        let price = price_in_range(number(price)?)?;
        let mut quotes = [None; SIZES.len()];
        let mut next = 0; // the first size that may still come
        for _ in 0..up_to(count, SIZES.len() as u64)? {
            let [name, size, out] = lines.row()?;
            if name != b"q" {
                return Err(Failure::BadLine);
            }
            rows += 1;
            let size = up_to(size, 10_000)?;
            while next < SIZES.len() && SIZES[next] != size {
                next += 1;
            }
            if next == SIZES.len() {
                return Err(Failure::BadOrder);
            }
            quotes[next] = Some(number(out)?);
            next += 1;
        }
        hooked.push(HookedPool { down, price, quotes });
    }

    let [end] = lines.header(b"end")?;
    if number(end)? != small(rows) || !lines.finished() {
        return Err(Failure::BadEnd);
    }
    if pools.len() + hooked.len() == 0 || pools.len() > MAX_POOLS || hooked.len() > MAX_POOLS {
        return Err(Failure::BadPools);
    }
    if sellable.is_zero() {
        return Err(Failure::NothingSellable);
    }
    Ok(Snapshot {
        sellable,
        pools,
        hooked,
    })
}
