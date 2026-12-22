//! A sale across several pools.
use crate::failure::Failure;
use crate::swap::{Pool, Sale, State, sell};
use crate::ticks::Edges;
use crate::u256::{U256, ZERO, add, div_up, small, sub};

pub const SLICES: u64 = 64;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Leg {
    pub used: U256,
    pub out: U256,
}
const NOTHING: Leg = Leg { used: ZERO, out: ZERO };

/// One leg for each pool, in the order of the pools.
#[derive(Clone, Debug)]
pub struct Route {
    pub legs: Vec<Leg>,
    pub used: U256,
    pub out: U256,
}

fn total(legs: Vec<Leg>) -> Result<Route, Failure> {
    let mut used = ZERO;
    let mut out = ZERO;
    for leg in &legs {
        used = add(used, leg.used)?;
        out = add(out, leg.out)?;
    }
    Ok(Route { legs, used, out })
}

fn as_one_swap(pool: &Pool, amount: U256, edges: &mut Edges) -> Result<Leg, Failure> {
    if amount.is_zero() {
        return Ok(NOTHING);
    }
    let sale = sell(pool, pool.start, amount, edges)?;
    Ok(Leg {
        used: sale.used,
        out: sale.out,
    })
}

/// Splits a sale in 64 slices. Each slice goes to the pool that pays the most for it. The result holds what each pool
/// gets in total.
fn split(pools: &[Pool], amount: U256, edges: &mut Edges) -> Result<Vec<U256>, Failure> {
    let mut states: Vec<State> = Vec::with_capacity(pools.len());
    for pool in pools {
        states.push(pool.start);
    }
    let mut shares = vec![ZERO; pools.len()];
    // Only the pool that took the last slice changes, so every other quote still holds.
    let mut quotes: Vec<Option<Sale>> = vec![None; pools.len()];
    let slice = div_up(amount, small(SLICES))?;
    let mut left = amount;
    let mut size = ZERO;
    while !left.is_zero() {
        let next = slice.min(left);
        if next != size {
            size = next;
            quotes.fill(None);
        }
        let mut best: Option<(usize, Sale)> = None;
        for i in 0..pools.len() {
            let quote = match quotes[i] {
                Some(known) => known,
                None => sell(&pools[i], states[i], size, edges)?,
            };
            quotes[i] = Some(quote);
            let more = match best {
                Some((_, top)) => quote.out > top.out,
                None => !quote.out.is_zero(),
            };
            if more {
                best = Some((i, quote));
            }
        }
        let Some((i, sale)) = best else { break };
        states[i] = sale.state;
        shares[i] = add(shares[i], sale.used)?;
        left = sub(left, sale.used)?;
        quotes[i] = None;
    }
    Ok(shares)
}

pub fn route(pools: &[Pool], amount: U256, edges: &mut Edges) -> Result<Route, Failure> {
    if pools.len() == 1 {
        return total(vec![as_one_swap(&pools[0], amount, edges)?]);
    }
    // Each pool's share is priced again as one swap from the starting state, so that Uniswap's quoter can check it.
    let shares = split(pools, amount, edges)?;
    let mut legs = Vec::with_capacity(pools.len());
    for i in 0..pools.len() {
        legs.push(as_one_swap(&pools[i], shares[i], edges)?);
    }
    let mut chosen = total(legs)?;
    // Never do worse than sending everything to one pool. The split wins a tie, then the lowest index.
    for i in 0..pools.len() {
        let leg = as_one_swap(&pools[i], amount, edges)?;
        if leg.out > chosen.out {
            let mut legs = vec![NOTHING; pools.len()];
            legs[i] = leg;
            chosen = total(legs)?;
        }
    }
    Ok(chosen)
}
