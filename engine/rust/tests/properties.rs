//! The properties of docs/05 section 5.2, tested on this engine. E1 is in `numbers.rs`. The step-by-step match with
//! Uniswap, E4, is what `engine/parity` and `PoolParity.t.sol` test.
mod common;
use common::Random;
use kireal_engine::amounts::{amount0_delta, amount1_delta};
use kireal_engine::curve::{Curve, curve_buy, curve_sell};
use kireal_engine::failure::Failure;
use kireal_engine::step::swap_step;
use kireal_engine::ticks::{
    MAX_SQRT_PRICE, MAX_TICK, MIN_SQRT_PRICE, MIN_TICK, sqrt_price_at_tick, tick_at_sqrt_price,
};
use kireal_engine::u256::{ONE, U256, ZERO, add, mul_div, small, sub};
use kireal_engine::vesting::vested;

fn price(r: &mut Random) -> U256 {
    let tick = r.below((MAX_TICK - MIN_TICK) as u64) as i32 + MIN_TICK;
    let low = sqrt_price_at_tick(tick).unwrap();
    let width = sub(sqrt_price_at_tick(tick + 1).unwrap(), low).unwrap();
    // Anywhere between two ticks, and often exactly on one.
    let part = if r.below(4) == 0 {
        ZERO
    } else {
        mul_div(width, small(r.word() >> 1), small(1 << 63)).unwrap()
    };
    add(low, part).unwrap()
}

#[test]
fn e2_rounding_differs_by_at_most_one() {
    let mut r = Random::new(11);
    for _ in 0..200_000 {
        let (a, b) = (price(&mut r), price(&mut r));
        let liquidity = r.sized(128).as_u128().unwrap();
        for delta in [amount0_delta, amount1_delta] {
            let up = delta(a, b, liquidity, true).unwrap();
            let down = delta(a, b, liquidity, false).unwrap();
            assert!(up == down || up == add(down, ONE).unwrap());
            assert_eq!(delta(b, a, liquidity, true), Ok(up));
        }
    }
}

#[test]
fn e3_a_step_stays_within_its_amount_and_its_target() {
    let mut r = Random::new(12);
    let mut reached = 0;
    let mut stopped = 0;
    for _ in 0..200_000 {
        let (from, target) = (price(&mut r), price(&mut r));
        let liquidity = r.sized(128).as_u128().unwrap();
        let remaining = r.sized(255);
        let fee = r.below(1_000_000);
        let Ok(step) = swap_step(from, target, liquidity, remaining, fee) else {
            panic!("{from:?} {target:?} {liquidity} {remaining:?} {fee}");
        };
        let taken = add(step.amount_in, step.fee).unwrap();
        assert!(taken <= remaining);
        assert!(step.next >= from.min(target) && step.next <= from.max(target));
        if step.next == target {
            reached += 1;
        } else {
            // A step that ends before its target has used everything.
            assert_eq!(taken, remaining);
            stopped += 1;
        }
    }
    assert!(reached > 10_000 && stopped > 10_000, "{reached} {stopped}");
}

/// E5 and E6: the prices of all 1,774,545 ticks stay in range and rise, and the way back finds every tick below the
/// last one. The last one's price is refused, as it is by Uniswap, because no pool can reach it.
#[test]
fn e5_e6_every_tick() {
    assert_eq!(MAX_TICK - MIN_TICK + 1, 1_774_545);
    let parts = std::thread::available_parallelism().map_or(4, |n| n.get().min(8)) as i32;
    std::thread::scope(|scope| {
        for part in 0..parts {
            scope.spawn(move || {
                let mut tick = MIN_TICK + part;
                while tick < MAX_TICK {
                    let here = sqrt_price_at_tick(tick).unwrap();
                    let above = sqrt_price_at_tick(tick + 1).unwrap();
                    assert!(here >= MIN_SQRT_PRICE && above <= MAX_SQRT_PRICE && here < above);
                    assert_eq!(tick_at_sqrt_price(here), Ok(tick));
                    assert_eq!(tick_at_sqrt_price(sub(above, ONE).unwrap()), Ok(tick));
                    tick += parts;
                }
            });
        }
    });
    assert_eq!(sqrt_price_at_tick(MIN_TICK), Ok(MIN_SQRT_PRICE));
    assert_eq!(sqrt_price_at_tick(MAX_TICK), Ok(MAX_SQRT_PRICE));
    assert_eq!(sqrt_price_at_tick(MAX_TICK + 1), Err(Failure::BadTick));
    assert_eq!(sqrt_price_at_tick(i32::MIN), Err(Failure::BadTick));
    assert_eq!(tick_at_sqrt_price(MAX_SQRT_PRICE), Err(Failure::BadPrice));
    assert_eq!(
        tick_at_sqrt_price(sub(MIN_SQRT_PRICE, ONE).unwrap()),
        Err(Failure::BadPrice)
    );
}

#[test]
fn v1_v2_vesting_never_falls_and_ends_at_the_total() {
    let mut r = Random::new(13);
    for _ in 0..50_000 {
        let total = r.sized(256);
        let start = 1_500_000_000 + r.below(1 << 29);
        let shift = r.below(40) as u32;
        let duration = r.below(1 << shift);
        let cliff = start + r.below(duration + 1);
        let mut before = ZERO;
        let mut time = start.saturating_sub(2);
        for _ in 0..12 {
            let now = vested(total, start, cliff, duration, time).unwrap();
            assert!(now >= before && now <= total);
            assert!(time >= cliff || now.is_zero());
            assert!(time < start + duration || now == total);
            before = now;
            time += r.below(duration / 4 + 2);
        }
        assert_eq!(vested(total, start, cliff, duration, start + duration), Ok(total));
        assert_eq!(vested(total, start, cliff, duration, u64::MAX), Ok(total));
    }
}

#[test]
fn c1_c2_c3_a_curve_can_pay_every_seller() {
    let mut r = Random::new(14);
    let mut trades = 0;
    for _ in 0..20_000 {
        let x0 = add(r.sized(90), ONE).unwrap();
        let y0 = add(r.sized(100), ONE).unwrap();
        let k = mul_div(x0, y0, ONE).unwrap();
        let mut curve = Curve {
            x: x0,
            y: y0,
            k,
            fee_bps: small(r.below(1_001)),
        };
        let mut stored = ZERO; // the ETH that went in without its fee, less everything that came out
        for _ in 0..r.below(20) {
            let held = sub(y0, curve.y).unwrap();
            let trade = if r.below(2) == 0 {
                let eth = r.sized(95);
                let trade = curve_buy(curve, eth).unwrap();
                stored = add(stored, sub(eth, trade.fee).unwrap()).unwrap();
                trade
            } else {
                let tokens = mul_div(held, small(r.below(1_001)), small(1_000)).unwrap();
                let trade = curve_sell(curve, x0, tokens).unwrap();
                stored = sub(stored, add(trade.out, trade.fee).unwrap()).unwrap();
                trade
            };
            curve.x = trade.x;
            curve.y = trade.y;
            trades += 1;
            assert!(mul_div(curve.x, curve.y, ONE).unwrap() >= k); // C1
            assert_eq!(sub(curve.x, x0), Ok(stored)); // C2
        }
        let all = sub(y0, curve.y).unwrap();
        assert_eq!(curve_sell(curve, x0, all).unwrap().x, x0); // C3
        assert_eq!(
            curve_sell(curve, x0, add(all, ONE).unwrap()),
            Err(Failure::ExceedsCirculating)
        );
    }
    assert!(trades > 100_000);
}
