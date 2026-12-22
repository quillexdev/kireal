//! Computes a `kireal-result,1` file from a snapshot file.
use crate::failure::Failure;
use crate::keccak::{keccak256, write_hex};
use crate::route::{Route, route};
use crate::snapshot::{SIZES, Snapshot, parse};
use crate::swap::{sell, spot_value};
use crate::ticks::Edges;
use crate::u256::{U256, ZERO, mul_div, small, write_decimal};

/// Appends `name,value,value…` and a line feed.
fn line(out: &mut Vec<u8>, name: &str, values: &[U256]) {
    out.extend_from_slice(name.as_bytes());
    for &value in values {
        out.push(b',');
        write_decimal(value, out);
    }
    out.push(b'\n');
}

pub fn run(bytes: &[u8]) -> Result<Vec<u8>, Failure> {
    let Snapshot {
        sellable,
        pools,
        hooked,
    } = parse(bytes)?;
    let mut edges = Edges::default();

    // The reference price comes from the pool that gives the most for the whole supply. A pool with a hook counts with
    // its largest quoted size. The earlier pool wins a tie.
    let mut most: Option<U256> = None;
    let mut name = String::new();
    let mut price = ZERO;
    let mut down = false;
    for i in 0..pools.len() {
        let pool = &pools[i];
        let sale = sell(pool, pool.start, sellable, &mut edges)?;
        if most.is_none_or(|known| sale.out > known) {
            most = Some(sale.out);
            name = format!("p{i}");
            price = pool.start.price;
            down = pool.down;
        }
    }
    for i in 0..hooked.len() {
        let pool = &hooked[i];
        let mut deepest = ZERO;
        for quote in pool.quotes {
            deepest = quote.unwrap_or(deepest);
        }
        if most.is_none_or(|known| deepest > known) {
            most = Some(deepest);
            name = format!("h{i}");
            price = pool.price;
            down = pool.down;
        }
    }
    let face = spot_value(price, down, sellable)?;

    let mut rows = Vec::new();
    let mut count = 0;
    for n in 0..SIZES.len() {
        let bps = SIZES[n];
        let size = small(bps);
        let amount = mul_div(sellable, size, small(10_000))?;
        let sale = if pools.is_empty() {
            Route {
                legs: Vec::new(),
                used: ZERO,
                out: ZERO,
            }
        } else {
            route(&pools, amount, &mut edges)?
        };
        line(
            &mut rows,
            "s",
            &[size, amount, sale.used, sale.out, spot_value(price, down, amount)?],
        );
        count += 1;
        for i in 0..sale.legs.len() {
            let leg = sale.legs[i];
            if !leg.used.is_zero() {
                line(&mut rows, "l", &[size, small(i as u64), leg.used, leg.out]);
                count += 1;
            }
        }
        // A quote has to beat the engine's own result, unless there are only pools with hooks.
        let mut best = String::from(if pools.is_empty() { "none" } else { "engine" });
        let mut top = sale.out;
        for i in 0..hooked.len() {
            let Some(quote) = hooked[i].quotes[n] else { continue };
            line(&mut rows, "q", &[size, small(i as u64), quote]);
            count += 1;
            if quote > top || best == "none" {
                best = format!("h{i}");
                top = quote;
            }
        }
        line(&mut rows, &format!("b,{bps},{best}"), &[top]);
        count += 1;
    }

    let mut out = Vec::with_capacity(rows.len() + 512);
    out.extend_from_slice(b"kireal-result,1\nsnapshot,");
    write_hex(&keccak256(bytes), &mut out);
    out.push(b'\n');
    line(&mut out, "sellable", &[sellable]);
    line(&mut out, &format!("reference,{name}"), &[]);
    line(&mut out, "face", &[face]);
    out.append(&mut rows);
    line(&mut out, "end", &[small(count)]);
    Ok(out)
}
