//! The 256-bit arithmetic, checked against a separate multiplication with 32-bit limbs.
#![allow(clippy::needless_range_loop)]
mod common;
use common::Random;
use kireal_engine::failure::Failure;
use kireal_engine::keccak::{keccak256, write_hex};
use kireal_engine::u256::{
    MAX, ONE, Q96, U256, ZERO, add, div, div_up, mul_div, mul_div_up, mul_shift, parse_decimal, small, sub, times_q96,
    wide, write_decimal,
};
use std::cmp::Ordering;

/// A 512-bit number with the lowest limb first.
type Wide = [u32; 16];

fn halves(value: U256) -> [u32; 8] {
    let mut out = [0; 8];
    for i in 0..4 {
        out[2 * i] = value.limbs[i] as u32;
        out[2 * i + 1] = (value.limbs[i] >> 32) as u32;
    }
    out
}
fn times(a: U256, b: U256) -> Wide {
    let (a, b) = (halves(a), halves(b));
    let mut out = [0; 16];
    for i in 0..8 {
        let mut carry = 0u64;
        for j in 0..8 {
            let sum = a[i] as u64 * b[j] as u64 + out[i + j] as u64 + carry;
            out[i + j] = sum as u32;
            carry = sum >> 32;
        }
        out[i + 8] = carry as u32;
    }
    out
}
fn compare(a: &Wide, b: &Wide) -> Ordering {
    for i in (0..16).rev() {
        if a[i] != b[i] {
            return a[i].cmp(&b[i]);
        }
    }
    Ordering::Equal
}
/// a - b, when a is at least b.
fn minus(a: &Wide, b: &Wide) -> Wide {
    let mut out = [0; 16];
    let mut borrow = 0i64;
    for i in 0..16 {
        let have = a[i] as i64 - b[i] as i64 - borrow;
        borrow = if have < 0 { 1 } else { 0 };
        out[i] = (have + (borrow << 32)) as u32;
    }
    assert_eq!(borrow, 0);
    out
}
fn widen(value: U256) -> Wide {
    times(value, ONE)
}

/// E1: the result is exact, or it is refused because it needs more than 256 bits.
fn check(a: U256, b: U256, d: U256) {
    let whole = times(a, b);
    let mut above = [0; 16];
    above[..8].copy_from_slice(&whole[8..]);
    let too_large = compare(&above, &widen(d)) != Ordering::Less;
    match mul_div(a, b, d) {
        Ok(floor) => {
            assert!(!too_large);
            let back = times(floor, d);
            assert_ne!(compare(&back, &whole), Ordering::Greater, "{a:?} * {b:?} / {d:?}");
            let rest = minus(&whole, &back);
            assert_eq!(compare(&rest, &widen(d)), Ordering::Less, "{a:?} * {b:?} / {d:?}");
            let exact = rest == [0; 16];
            let expected = if exact { Ok(floor) } else { add(floor, ONE) };
            assert_eq!(mul_div_up(a, b, d), expected, "{a:?} * {b:?} / {d:?}");
        }
        Err(failure) => {
            assert_eq!((failure, too_large), (Failure::Overflow, true), "{a:?} * {b:?} / {d:?}");
            assert_eq!(mul_div_up(a, b, d), Err(Failure::Overflow));
        }
    }
}

#[test]
fn e1_division_is_exact_or_refused() {
    let mut r = Random::new(1);
    let mut refused = 0;
    for _ in 0..1_000_000 {
        let (a, b, d) = (r.any(), r.any(), r.any());
        if d.is_zero() {
            assert_eq!(mul_div(a, b, d), Err(Failure::DivZero));
            assert_eq!(mul_div_up(a, b, d), Err(Failure::DivZero));
            continue;
        }
        check(a, b, d);
        if mul_div(a, b, d).is_err() {
            refused += 1;
        }
    }
    assert!(refused > 100_000 && refused < 900_000, "{refused}");
}

#[test]
fn division_takes_the_rare_paths() {
    // The first guess for a digit is too large even after its correction, so the divisor has to go back in.
    const TOP: u64 = 1 << 63;
    let number = |limbs: [u64; 4]| U256 { limbs };
    let cases = [
        ([3, 0, TOP, 0], [1, 0, 1 << 61, 0], 3),
        ([0, 0, TOP, TOP - 1], [1, 0, TOP, 0], u64::MAX - 1),
        ([0, u64::MAX - 1, 0, TOP], [u64::MAX, 0, TOP, 0], u64::MAX),
    ];
    for (value, by, quotient) in cases {
        assert_eq!(div(number(value), number(by)), Ok(small(quotient)));
        check(number(value), ONE, number(by));
    }
    check(MAX, MAX, MAX);
    check(MAX, MAX, sub(MAX, ONE).unwrap());
    check(MAX, ONE, ONE);
    check(ZERO, MAX, MAX);
    // Only rounding up needs one bit too many here.
    let a = parse_decimal(b"535006138814359").unwrap();
    let b = parse_decimal(b"432862656469423142931042426214547535783388063929571229938474969").unwrap();
    assert_eq!(mul_div(a, b, small(2)), Ok(MAX));
    assert_eq!(mul_div_up(a, b, small(2)), Err(Failure::Overflow));
}

#[test]
fn sums_fit_or_are_refused() {
    let mut r = Random::new(2);
    for _ in 0..200_000 {
        let (a, b) = (r.any(), r.any());
        match add(a, b) {
            Ok(sum) => {
                assert_eq!(sub(sum, b), Ok(a));
                assert_eq!(sub(sum, a), Ok(b));
                assert!(sum >= a && sum >= b);
            }
            Err(failure) => {
                assert_eq!(failure, Failure::Overflow);
                assert!(a > sub(MAX, b).unwrap());
            }
        }
        assert_eq!(sub(a, b).is_ok(), a >= b);
        let (c, d) = (r.word() as u128 * r.word() as u128, r.word() as u128);
        assert_eq!(add(wide(c), wide(d)), Ok(wide(c + d)));
        assert_eq!(wide(c).cmp(&wide(d)), c.cmp(&d));
        assert_eq!(wide(c).as_u128(), Some(c));
    }
    assert_eq!(MAX.as_u128(), None);
}

#[test]
fn shifts_equal_divisions() {
    let mut r = Random::new(3);
    for _ in 0..200_000 {
        let (a, b) = (r.any(), r.any());
        for (bits, unit) in [
            (0, ONE),
            (32, small(1 << 32)),
            (96, Q96),
            (128, U256 { limbs: [0, 0, 1, 0] }),
        ] {
            assert_eq!(mul_shift(a, b, bits, false), mul_div(a, b, unit));
            assert_eq!(mul_shift(a, b, bits, true), mul_div_up(a, b, unit));
        }
        let liquidity = r.word() as u128 * r.word() as u128;
        assert_eq!(Ok(times_q96(liquidity)), mul_div(wide(liquidity), Q96, ONE));
        if !b.is_zero() {
            assert_eq!(div(a, b), mul_div(a, ONE, b));
            assert_eq!(div_up(a, b), mul_div_up(a, ONE, b));
        }
    }
    // Zero divided by zero rounds up to zero, as in Uniswap's divRoundingUp.
    assert_eq!(div_up(ZERO, ZERO), Ok(ZERO));
    assert_eq!(div_up(ONE, ZERO), Err(Failure::DivZero));
}

fn text(value: U256) -> String {
    let mut out = Vec::new();
    write_decimal(value, &mut out);
    String::from_utf8(out).unwrap()
}

#[test]
fn decimals_survive_a_round_trip() {
    let mut r = Random::new(4);
    for _ in 0..200_000 {
        let value = r.any();
        assert_eq!(parse_decimal(text(value).as_bytes()), Some(value));
        let word = r.word() as u128 * r.word() as u128;
        assert_eq!(text(wide(word)), word.to_string());
    }
    const LARGEST: &str = "115792089237316195423570985008687907853269984665640564039457584007913129639935";
    assert_eq!(text(MAX), LARGEST);
    assert_eq!(text(ZERO), "0");
    assert_eq!(text(U256 { limbs: [0, 1, 0, 0] }), "18446744073709551616");
    for refused in [
        "",
        "00",
        "01",
        "-1",
        "+1",
        "1 ",
        "1e3",
        "0x1",
        "115792089237316195423570985008687907853269984665640564039457584007913129639936",
        "999999999999999999999999999999999999999999999999999999999999999999999999999999",
        "1000000000000000000000000000000000000000000000000000000000000000000000000000000",
    ] {
        assert_eq!(parse_decimal(refused.as_bytes()), None, "{refused}");
    }
}

#[test]
fn hashes_match_known_values() {
    let hash = |bytes: &[u8]| {
        let mut out = Vec::new();
        write_hex(&keccak256(bytes), &mut out);
        String::from_utf8(out).unwrap()
    };
    assert_eq!(
        hash(b""),
        "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470"
    );
    assert_eq!(
        hash(b"abc"),
        "0x4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45"
    );
}
