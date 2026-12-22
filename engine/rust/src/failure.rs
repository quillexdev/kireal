/// Why a file or a formula was refused. The codes and exit codes are part of the format, see docs/04 section 9.3.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Failure {
    BadEncoding,
    BadHeader,
    BadVersion,
    BadLine,
    BadNumber,
    BadAddress,
    BadOrder,
    BadEnd,
    BadPrice,
    BadTick,
    BadPools,
    BadLiquidity,
    Overflow,
    DivZero,
    SupplyMismatch,
    BadCurve,
    ExceedsCirculating,
    NothingSellable,
}

impl Failure {
    pub fn code(self) -> &'static str {
        match self {
            Failure::BadEncoding => "BAD_ENCODING",
            Failure::BadHeader => "BAD_HEADER",
            Failure::BadVersion => "BAD_VERSION",
            Failure::BadLine => "BAD_LINE",
            Failure::BadNumber => "BAD_NUMBER",
            Failure::BadAddress => "BAD_ADDRESS",
            Failure::BadOrder => "BAD_ORDER",
            Failure::BadEnd => "BAD_END",
            Failure::BadPrice => "BAD_PRICE",
            Failure::BadTick => "BAD_TICK",
            Failure::BadPools => "BAD_POOLS",
            Failure::BadLiquidity => "BAD_LIQUIDITY",
            Failure::Overflow => "OVERFLOW",
            Failure::DivZero => "DIV_ZERO",
            Failure::SupplyMismatch => "SUPPLY_MISMATCH",
            Failure::BadCurve => "BAD_CURVE",
            Failure::ExceedsCirculating => "EXCEEDS_CIRCULATING",
            Failure::NothingSellable => "NOTHING_SELLABLE",
        }
    }

    pub fn exit(self) -> u8 {
        match self {
            Failure::BadLiquidity
            | Failure::Overflow
            | Failure::DivZero
            | Failure::SupplyMismatch
            | Failure::BadCurve
            | Failure::ExceedsCirculating => 3,
            Failure::NothingSellable => 4,
            _ => 2,
        }
    }
}
