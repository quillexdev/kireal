//! Unsigned 256-bit integers. A result that doesn't fit is refused, never cut off.
use crate::failure::Failure;
use std::cmp::Ordering;

/// Four 64-bit limbs, the lowest first.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct U256 {
    pub limbs: [u64; 4],
}

pub const ZERO: U256 = U256 { limbs: [0; 4] };
pub const ONE: U256 = small(1);
pub const MAX: U256 = U256 { limbs: [u64::MAX; 4] };
/// The largest signed 256-bit number.
pub const MAX_I256: U256 = U256 {
    limbs: [u64::MAX, u64::MAX, u64::MAX, u64::MAX >> 1],
};
pub const MAX_U160: U256 = U256 {
    limbs: [u64::MAX, u64::MAX, u32::MAX as u64, 0],
};
/// 2^96. Prices have this many parts in one.
pub const Q96: U256 = U256 {
    limbs: [0, 1 << 32, 0, 0],
};

pub const fn small(value: u64) -> U256 {
    U256 {
        limbs: [value, 0, 0, 0],
    }
}
pub const fn wide(value: u128) -> U256 {
    U256 {
        limbs: [value as u64, (value >> 64) as u64, 0, 0],
    }
}

impl Ord for U256 {
    fn cmp(&self, other: &U256) -> Ordering {
        for i in [3, 2, 1, 0] {
            if self.limbs[i] != other.limbs[i] {
                return if self.limbs[i] < other.limbs[i] {
                    Ordering::Less
                } else {
                    Ordering::Greater
                };
            }
        }
        Ordering::Equal
    }
}
impl PartialOrd for U256 {
    fn partial_cmp(&self, other: &U256) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl U256 {
    pub fn is_zero(self) -> bool {
        self == ZERO
    }
    /// The value, if it fits in 128 bits.
    pub fn as_u128(self) -> Option<u128> {
        if self.limbs[2] != 0 || self.limbs[3] != 0 {
            return None;
        }
        Some(self.limbs[0] as u128 | (self.limbs[1] as u128) << 64)
    }
}

pub fn add(a: U256, b: U256) -> Result<U256, Failure> {
    let mut limbs = [0u64; 4];
    let mut carry = 0u128;
    for i in 0..4 {
        let sum = a.limbs[i] as u128 + b.limbs[i] as u128 + carry;
        limbs[i] = sum as u64;
        carry = sum >> 64;
    }
    if carry == 0 {
        Ok(U256 { limbs })
    } else {
        Err(Failure::Overflow)
    }
}

pub fn sub(a: U256, b: U256) -> Result<U256, Failure> {
    if b > a {
        return Err(Failure::Overflow);
    }
    let mut limbs = [0u64; 4];
    let mut borrow = 0u128;
    for i in 0..4 {
        let have = a.limbs[i] as u128 + (1 << 64) - borrow - b.limbs[i] as u128;
        limbs[i] = have as u64;
        borrow = 1 - (have >> 64);
    }
    Ok(U256 { limbs })
}

/// value * 2^96. A liquidity has 128 bits, so this always fits.
pub fn times_q96(value: u128) -> U256 {
    let low = value as u64;
    let high = (value >> 64) as u64;
    U256 {
        limbs: [0, low << 32, low >> 32 | high << 32, high >> 32],
    }
}

/// The whole product, which can need 512 bits.
fn product(a: U256, b: U256) -> [u64; 8] {
    let mut out = [0u64; 8];
    for i in 0..4 {
        if a.limbs[i] == 0 {
            continue;
        }
        let mut carry = 0u128;
        for j in 0..4 {
            let sum = a.limbs[i] as u128 * b.limbs[j] as u128 + out[i + j] as u128 + carry;
            out[i + j] = sum as u64;
            carry = sum >> 64;
        }
        out[i + 4] = carry as u64;
    }
    out
}

fn used(limbs: &[u64]) -> usize {
    let mut n = limbs.len();
    while n > 0 && limbs[n - 1] == 0 {
        n -= 1;
    }
    n
}

/// Quotient and remainder. This is the schoolbook division of Knuth's algorithm D with 64-bit digits.
fn divide(value: &[u64; 8], by: U256) -> ([u64; 8], U256) {
    let n = used(&by.limbs);
    let m = used(value);
    let mut quotient = [0u64; 8];
    if n == 1 {
        let digit = by.limbs[0] as u128;
        let mut rest = 0u128;
        for i in (0..m).rev() {
            let part = rest << 64 | value[i] as u128;
            quotient[i] = (part / digit) as u64;
            rest = part % digit;
        }
        return (quotient, wide(rest));
    }
    if m < n {
        return (
            quotient,
            U256 {
                limbs: [value[0], value[1], value[2], value[3]],
            },
        );
    }

    // Shift both numbers, so that the divisor's highest bit is set. Then a guess for a digit is at most two too large.
    let shift = by.limbs[n - 1].leading_zeros();
    let mut divisor = [0u64; 4];
    let mut rest = [0u64; 9];
    if shift == 0 {
        divisor = by.limbs;
        rest[..8].copy_from_slice(value);
    } else {
        for i in 0..n {
            let below = if i > 0 { by.limbs[i - 1] >> (64 - shift) } else { 0 };
            divisor[i] = by.limbs[i] << shift | below;
        }
        rest[m] = value[m - 1] >> (64 - shift);
        for i in 0..m {
            let below = if i > 0 { value[i - 1] >> (64 - shift) } else { 0 };
            rest[i] = value[i] << shift | below;
        }
    }

    let first = divisor[n - 1] as u128;
    let second = divisor[n - 2] as u128;
    for j in (0..=m - n).rev() {
        let top = (rest[j + n] as u128) << 64 | rest[j + n - 1] as u128;
        let mut guess = top / first;
        let mut left = top - guess * first;
        while guess >> 64 != 0 || guess * second > (left << 64 | rest[j + n - 2] as u128) {
            guess -= 1;
            left += first;
            if left >> 64 != 0 {
                break;
            }
        }
        let mut carry = 0u128;
        let mut borrow = 0u128;
        for i in 0..n {
            let part = guess * divisor[i] as u128 + carry;
            carry = part >> 64;
            let have = rest[i + j] as u128 + (1 << 64) - borrow - (part as u64) as u128;
            rest[i + j] = have as u64;
            borrow = 1 - (have >> 64);
        }
        let owed = carry + borrow;
        let have = rest[j + n] as u128;
        if have >= owed {
            rest[j + n] = (have - owed) as u64;
        } else {
            // The guess was still one too large, so the divisor goes back in once. The carry closes the open borrow.
            guess -= 1;
            let mut carry = 0u128;
            for i in 0..n {
                let sum = rest[i + j] as u128 + divisor[i] as u128 + carry;
                rest[i + j] = sum as u64;
                carry = sum >> 64;
            }
            rest[j + n] = (have + (1 << 64) - owed + carry) as u64;
        }
        quotient[j] = guess as u64;
    }

    let mut remainder = ZERO;
    for i in 0..n {
        let above = if shift > 0 && i + 1 < n {
            rest[i + 1] << (64 - shift)
        } else {
            0
        };
        remainder.limbs[i] = rest[i] >> shift | above;
    }
    (quotient, remainder)
}

fn narrow(value: &[u64; 8]) -> Result<U256, Failure> {
    if used(value) > 4 {
        return Err(Failure::Overflow);
    }
    Ok(U256 {
        limbs: [value[0], value[1], value[2], value[3]],
    })
}

/// floor(a * b / d)
pub fn mul_div(a: U256, b: U256, d: U256) -> Result<U256, Failure> {
    if d.is_zero() {
        return Err(Failure::DivZero);
    }
    let (quotient, _) = divide(&product(a, b), d);
    narrow(&quotient)
}

/// ceil(a * b / d)
pub fn mul_div_up(a: U256, b: U256, d: U256) -> Result<U256, Failure> {
    if d.is_zero() {
        return Err(Failure::DivZero);
    }
    let (quotient, remainder) = divide(&product(a, b), d);
    let floor = narrow(&quotient)?;
    if remainder.is_zero() {
        Ok(floor)
    } else {
        add(floor, ONE)
    }
}

/// floor(a / b)
pub fn div(a: U256, b: U256) -> Result<U256, Failure> {
    mul_div(a, ONE, b)
}

/// ceil(a / b)
pub fn div_up(a: U256, b: U256) -> Result<U256, Failure> {
    if a.is_zero() { Ok(ZERO) } else { mul_div_up(a, ONE, b) }
}

/// a * b / 2^bits, rounded down or up. It gives the same as `mul_div` and `mul_div_up`, without a division.
pub fn mul_shift(a: U256, b: U256, bits: u32, up: bool) -> Result<U256, Failure> {
    let value = product(a, b);
    let limb = (bits / 64) as usize;
    let shift = bits % 64;
    let mut out = [0u64; 8];
    for i in limb..8 {
        let above = if shift > 0 && i + 1 < 8 {
            value[i + 1] << (64 - shift)
        } else {
            0
        };
        out[i - limb] = value[i] >> shift | above;
    }
    let floor = narrow(&out)?;
    let mut lost = used(&value[..limb]) > 0;
    if shift > 0 && value[limb] << (64 - shift) != 0 {
        lost = true;
    }
    if up && lost { add(floor, ONE) } else { Ok(floor) }
}

/// Reads a decimal without a sign or leading zeros. It must have at most 78 digits and fit in 256 bits.
pub fn parse_decimal(text: &[u8]) -> Option<U256> {
    if text.is_empty() || text.len() > 78 || (text[0] == b'0' && text.len() > 1) {
        return None;
    }
    let mut value = ZERO;
    for &byte in text {
        if !byte.is_ascii_digit() {
            return None;
        }
        let mut carry = (byte - b'0') as u128;
        for limb in &mut value.limbs {
            let part = *limb as u128 * 10 + carry;
            *limb = part as u64;
            carry = part >> 64;
        }
        if carry != 0 {
            return None;
        }
    }
    Some(value)
}

/// Appends the decimal digits of `value`.
pub fn write_decimal(value: U256, out: &mut Vec<u8>) {
    const CHUNK: u128 = 10_000_000_000_000_000_000; // the largest power of ten below 2^64
    let mut digits = [0u8; 80];
    let mut at = digits.len();
    let mut limbs = value.limbs;
    loop {
        let mut rest = 0u128;
        for i in (0..4).rev() {
            let part = rest << 64 | limbs[i] as u128;
            limbs[i] = (part / CHUNK) as u64;
            rest = part % CHUNK;
        }
        let done = limbs == [0; 4];
        let mut chunk = rest as u64;
        let mut count = 0;
        // Every chunk but the first one keeps its leading zeros.
        while chunk > 0 || (!done && count < 19) || (done && count == 0) {
            at -= 1;
            digits[at] = b'0' + (chunk % 10) as u8;
            chunk /= 10;
            count += 1;
        }
        if done {
            break;
        }
    }
    out.extend_from_slice(&digits[at..]);
}
