//! Random numbers that repeat with the same seed.
#![allow(dead_code)] // Each test file uses its own part of this.
use kireal_engine::u256::U256;

pub struct Random(u64);

impl Random {
    pub fn new(seed: u64) -> Random {
        Random(seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1)
    }
    /// xorshift64*
    pub fn word(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_f491_4f6c_dd1d)
    }
    pub fn below(&mut self, limit: u64) -> u64 {
        self.word() % limit
    }
    /// Between 1 and `bits` significant bits, or zero. Small and large numbers are equally likely.
    pub fn sized(&mut self, bits: u32) -> U256 {
        let count = self.below(bits as u64 + 1) as u32;
        let mut limbs = [0; 4];
        for (i, limb) in limbs.iter_mut().enumerate() {
            let from = 64 * i as u32;
            if count > from {
                *limb = self.word() >> (64 - (count - from).min(64));
            }
        }
        U256 { limbs }
    }
    /// Limbs at the edges of their range, where a long division has its rare cases.
    pub fn edges(&mut self) -> U256 {
        const EDGES: [u64; 7] = [0, 1, 2, (1 << 63) - 1, 1 << 63, u64::MAX - 1, u64::MAX];
        let mut limbs = [0; 4];
        let used = self.below(4) as usize + 1;
        for limb in limbs.iter_mut().take(used) {
            let n = self.below(8) as usize;
            *limb = if n < EDGES.len() { EDGES[n] } else { self.word() };
        }
        U256 { limbs }
    }
    pub fn any(&mut self) -> U256 {
        if self.below(2) == 0 {
            self.sized(256)
        } else {
            self.edges()
        }
    }
}
