// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {SqrtPriceMath} from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";
import {SwapMath} from "@uniswap/v4-core/src/libraries/SwapMath.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {VestingMath} from "./VestingMath.sol";

/// @title KirealMath
/// @notice The formulas behind Kireal's reports, callable by anyone. It holds no state and no funds.
///         Prices are Q64.96 square roots. Fees are in hundredths of a basis point unless named Bps.
///         Every function fails exactly where Kireal's engine refuses the same input.
contract KirealMath {
    uint256 public constant VERSION = 1;
    uint256 private constant BPS = 10_000;
    uint24 private constant PIPS = 1_000_000;
    uint256 private constant MAX_INT256 = (1 << 255) - 1;

    error InvalidInput();
    error ExceedsCirculating();

    /// @notice floor(a * b / d), with a 512-bit product.
    function mulDiv(uint256 a, uint256 b, uint256 d) external pure returns (uint256) {
        return FullMath.mulDiv(a, b, d);
    }

    /// @notice ceil(a * b / d), with a 512-bit product.
    function mulDivUp(uint256 a, uint256 b, uint256 d) external pure returns (uint256) {
        return FullMath.mulDivRoundingUp(a, b, d);
    }

    function sqrtPriceAtTick(int24 tick) external pure returns (uint160) {
        return TickMath.getSqrtPriceAtTick(tick);
    }

    /// @notice The greatest tick whose price is at most `sqrtPrice`.
    function tickAtSqrtPrice(uint160 sqrtPrice) external pure returns (int24) {
        return TickMath.getTickAtSqrtPrice(sqrtPrice);
    }

    /// @notice The amount of token0 between two prices.
    function amount0Delta(uint160 a, uint160 b, uint128 liquidity, bool roundUp) external pure returns (uint256) {
        return SqrtPriceMath.getAmount0Delta(a, b, liquidity, roundUp);
    }

    /// @notice The amount of token1 between two prices.
    function amount1Delta(uint160 a, uint160 b, uint128 liquidity, bool roundUp) external pure returns (uint256) {
        return SqrtPriceMath.getAmount1Delta(a, b, liquidity, roundUp);
    }

    /// @notice The price after `amountIn` goes in, without a fee.
    function nextSqrtPriceFromInput(uint160 sqrtPrice, uint128 liquidity, uint256 amountIn, bool zeroForOne)
        external
        pure
        returns (uint160)
    {
        return SqrtPriceMath.getNextSqrtPriceFromInput(sqrtPrice, liquidity, amountIn, zeroForOne);
    }

    /// @notice One exact-input step inside a single price range.
    function swapStep(uint160 sqrtPrice, uint160 target, uint128 liquidity, uint256 amountRemaining, uint24 feePips)
        external
        pure
        returns (uint160 next, uint256 amountIn, uint256 amountOut, uint256 fee)
    {
        if (amountRemaining > MAX_INT256 || feePips >= PIPS) revert InvalidInput();
        if (amountRemaining == 0) {
            // SwapMath reads zero as an exact-output step. A single unit that goes to the fee entirely takes the
            // exact-input path with nothing left to swap, which is what an empty step means here. That unit isn't part of
            // the answer, so its fee is left out.
            // slither-disable-next-line unused-return
            (next, amountIn, amountOut,) = SwapMath.computeSwapStep(sqrtPrice, target, liquidity, -1, PIPS - 1);
            return (next, amountIn, amountOut, 0);
        }
        // The check above makes this cast exact.
        // forge-lint: disable-next-line(unsafe-typecast)
        return SwapMath.computeSwapStep(sqrtPrice, target, liquidity, -int256(amountRemaining), feePips);
    }

    /// @notice Buys from a virtual-reserve launch curve. `k` stays x0 * y0 for the curve's whole life.
    function curveBuy(uint256 x, uint256 y, uint256 k, uint256 feeBps, uint256 ethIn)
        external
        pure
        returns (uint256 newX, uint256 newY, uint256 fee, uint256 tokensOut)
    {
        if (feeBps > BPS || x == 0) revert InvalidInput();
        fee = FullMath.mulDivRoundingUp(ethIn, feeBps, BPS);
        newX = x + (ethIn - fee);
        newY = _ceilDiv(k, newX);
        if (newY > y) revert InvalidInput();
        tokensOut = y - newY;
    }

    /// @notice Sells into the same curve. `x0` is the virtual ETH reserve that the curve started with.
    function curveSell(uint256 x, uint256 y, uint256 k, uint256 feeBps, uint256 x0, uint256 tokensIn)
        external
        pure
        returns (uint256 newX, uint256 newY, uint256 fee, uint256 ethOut)
    {
        if (feeBps > BPS || x0 == 0) revert InvalidInput();
        newY = y + tokensIn;
        if (newY > k / x0) revert ExceedsCirculating();
        newX = _ceilDiv(k, newY);
        if (newX > x) revert InvalidInput();
        uint256 gross = x - newX;
        fee = FullMath.mulDivRoundingUp(gross, feeBps, BPS);
        ethOut = gross - fee;
    }

    /// @notice How much of `total` has vested at `timestamp`. KirealLocks uses the same code.
    function vested(uint256 total, uint64 start, uint64 cliff, uint64 duration, uint64 timestamp)
        external
        pure
        returns (uint256)
    {
        return VestingMath.vested(total, start, cliff, duration, timestamp);
    }

    function _ceilDiv(uint256 a, uint256 b) private pure returns (uint256) {
        return a == 0 ? 0 : (a - 1) / b + 1;
    }
}
