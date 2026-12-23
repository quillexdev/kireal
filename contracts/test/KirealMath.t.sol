// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {SafeCast} from "@uniswap/v4-core/src/libraries/SafeCast.sol";
import {SqrtPriceMath} from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {stdError, Test} from "forge-std/Test.sol";
import {KirealMath} from "../src/KirealMath.sol";

/// @notice The exact error of every refusal in KirealMath, next to the last input that it still accepts. MathParity.t.sol
///         compares which inputs are refused, but not why.
contract KirealMathErrorsTest is Test {
    uint256 private constant MAX = type(uint256).max;
    uint160 private constant ONE = 1 << 96;
    /// @dev Uniswap's FullMath and the ABI's own checks don't name a reason.
    bytes private constant NO_REASON = "";
    KirealMath private math = new KirealMath();

    function test_mulDiv() public view {
        _accepts(abi.encodeCall(math.mulDiv, (MAX, MAX, MAX)));
        _refuses(abi.encodeCall(math.mulDiv, (MAX, MAX, MAX - 1)), NO_REASON);
        _refuses(abi.encodeCall(math.mulDiv, (1, 1, 0)), NO_REASON);
    }

    function test_mulDivUp() public view {
        _accepts(abi.encodeCall(math.mulDivUp, (MAX, MAX, MAX)));
        _refuses(abi.encodeCall(math.mulDivUp, (MAX, MAX, MAX - 1)), NO_REASON);
        _refuses(abi.encodeCall(math.mulDivUp, (1, 1, 0)), NO_REASON);
        // Half of this product is 2^256 - 0.5. Only rounding up goes over the limit.
        (uint256 a, uint256 b) = (535006138814359, 432862656469423142931042426214547535783388063929571229938474969);
        _accepts(abi.encodeCall(math.mulDiv, (a, b, 2)));
        _refuses(abi.encodeCall(math.mulDivUp, (a, b, 2)), NO_REASON);
    }

    function test_sqrtPriceAtTick() public view {
        int24[2] memory last = [TickMath.MIN_TICK, TickMath.MAX_TICK];
        int24[2] memory beyond = [last[0] - 1, last[1] + 1];
        for (uint256 i; i < 2; ++i) {
            _accepts(abi.encodeCall(math.sqrtPriceAtTick, (last[i])));
            _refuses(
                abi.encodeCall(math.sqrtPriceAtTick, (beyond[i])),
                abi.encodeWithSelector(TickMath.InvalidTick.selector, beyond[i])
            );
        }
    }

    function test_tickAtSqrtPrice() public view {
        uint160[2] memory last = [TickMath.MIN_SQRT_PRICE, TickMath.MAX_SQRT_PRICE - 1];
        uint160[2] memory beyond = [last[0] - 1, last[1] + 1];
        for (uint256 i; i < 2; ++i) {
            _accepts(abi.encodeCall(math.tickAtSqrtPrice, (last[i])));
            _refuses(
                abi.encodeCall(math.tickAtSqrtPrice, (beyond[i])),
                abi.encodeWithSelector(TickMath.InvalidSqrtPrice.selector, beyond[i])
            );
        }
    }

    function test_amount0Delta() public view {
        bytes memory reason = abi.encodeWithSelector(SqrtPriceMath.InvalidPrice.selector);
        _accepts(abi.encodeCall(math.amount0Delta, (1, ONE, 1e18, true)));
        _refuses(abi.encodeCall(math.amount0Delta, (0, ONE, 1e18, true)), reason);
        _refuses(abi.encodeCall(math.amount0Delta, (ONE, 0, 1e18, false)), reason);
    }

    function test_nextSqrtPriceFromInput() public view {
        bytes memory reason = abi.encodeWithSelector(SqrtPriceMath.InvalidPriceOrLiquidity.selector);
        for (uint256 i; i < 2; ++i) {
            bool zeroForOne = i == 0;
            _accepts(abi.encodeCall(math.nextSqrtPriceFromInput, (ONE, 1, 1, zeroForOne)));
            _refuses(abi.encodeCall(math.nextSqrtPriceFromInput, (0, 1, 1, zeroForOne)), reason);
            _refuses(abi.encodeCall(math.nextSqrtPriceFromInput, (ONE, 0, 1, zeroForOne)), reason);
        }
        // So much token0 that the sum below the line doesn't fit into 256 bits.
        _accepts(abi.encodeCall(math.nextSqrtPriceFromInput, (ONE, 1, MAX - 1, true)));
        _refuses(abi.encodeCall(math.nextSqrtPriceFromInput, (ONE, 1, MAX, true)), stdError.arithmeticError);
        // Token1 raises the price: first beyond 160 bits, then beyond 256 bits, and then in the division before that.
        _accepts(abi.encodeCall(math.nextSqrtPriceFromInput, (ONE, 1, (1 << 64) - 2, false)));
        _refuses(
            abi.encodeCall(math.nextSqrtPriceFromInput, (ONE, 1, (1 << 64) - 1, false)),
            abi.encodeWithSelector(SafeCast.SafeCastOverflow.selector)
        );
        _refuses(abi.encodeCall(math.nextSqrtPriceFromInput, (ONE, 1, (1 << 160) - 1, false)), stdError.arithmeticError);
        _refuses(abi.encodeCall(math.nextSqrtPriceFromInput, (ONE, 1, 1 << 160, false)), NO_REASON);
    }

    function test_swapStep() public view {
        bytes memory reason = abi.encodeWithSelector(KirealMath.InvalidInput.selector);
        uint256 most = uint256(type(int256).max);
        _accepts(abi.encodeCall(math.swapStep, (ONE, ONE / 2, 1e18, most, 999_999)));
        _refuses(abi.encodeCall(math.swapStep, (ONE, ONE / 2, 1e18, most + 1, 999_999)), reason);
        _refuses(abi.encodeCall(math.swapStep, (ONE, ONE / 2, 1e18, MAX, 0)), reason);
        _refuses(abi.encodeCall(math.swapStep, (ONE, ONE / 2, 1e18, 1, 1_000_000)), reason);
        _refuses(abi.encodeCall(math.swapStep, (ONE, ONE / 2, 1e18, 0, type(uint24).max)), reason);

        _accepts(abi.encodeCall(math.swapStep, (ONE, ONE / 2, 1e18, 0, 3000)));
        reason = abi.encodeWithSelector(SqrtPriceMath.InvalidPrice.selector);
        _refuses(abi.encodeCall(math.swapStep, (ONE, 0, 1e18, 1, 3000)), reason);
        // A start at zero has the same error if the step reaches its target, and another one if it ends before that.
        _refuses(abi.encodeCall(math.swapStep, (0, ONE, 1e18, 1e30, 3000)), reason);
        reason = abi.encodeWithSelector(SqrtPriceMath.InvalidPriceOrLiquidity.selector);
        _refuses(abi.encodeCall(math.swapStep, (0, ONE, 1e18, 1, 3000)), reason);
        _refuses(abi.encodeCall(math.swapStep, (0, ONE, 1e18, 0, 3000)), reason);
    }

    function test_curveBuy() public view {
        bytes memory reason = abi.encodeWithSelector(KirealMath.InvalidInput.selector);
        (uint256 x, uint256 y, uint256 k) = (10e18, 1000e18, 10_000e36);
        _accepts(abi.encodeCall(math.curveBuy, (x, y, k, 10_000, 1e18)));
        _refuses(abi.encodeCall(math.curveBuy, (x, y, k, 10_001, 1e18)), reason);
        _refuses(abi.encodeCall(math.curveBuy, (0, y, k, 100, 1e18)), reason);
        // The reserve lacks one unit of what `k` asks for, so a buy of nothing would have to add it.
        _accepts(abi.encodeCall(math.curveBuy, (x, y, k, 100, 0)));
        _refuses(abi.encodeCall(math.curveBuy, (x, y - 1, k, 100, 0)), reason);
        _accepts(abi.encodeCall(math.curveBuy, (x, y, k, 0, MAX - x)));
        _refuses(abi.encodeCall(math.curveBuy, (x, y, k, 0, MAX - x + 1)), stdError.arithmeticError);
    }

    function test_curveSell() public view {
        // The curve above after 10 ETH went in: 500 of its 1,000 tokens are out.
        (uint256 x, uint256 y, uint256 k, uint256 x0) = (20e18, 500e18, 10_000e36, 10e18);
        _accepts(abi.encodeCall(math.curveSell, (x, y, k, 100, x0, 500e18)));
        _refuses(
            abi.encodeCall(math.curveSell, (x, y, k, 100, x0, 500e18 + 1)),
            abi.encodeWithSelector(KirealMath.ExceedsCirculating.selector)
        );

        bytes memory reason = abi.encodeWithSelector(KirealMath.InvalidInput.selector);
        _accepts(abi.encodeCall(math.curveSell, (x, y, k, 10_000, x0, 1)));
        _refuses(abi.encodeCall(math.curveSell, (x, y, k, 10_001, x0, 1)), reason);
        _refuses(abi.encodeCall(math.curveSell, (x, y, k, 100, 0, 1)), reason);
        // The reserve lacks one wei of what `k` asks for, so a sale of nothing would have to add it.
        _accepts(abi.encodeCall(math.curveSell, (x, y, k, 100, x0, 0)));
        _refuses(abi.encodeCall(math.curveSell, (x - 1, y, k, 100, x0, 0)), reason);

        _refuses(abi.encodeCall(math.curveSell, (x, y, k, 100, x0, MAX - y + 1)), stdError.arithmeticError);
        // Without any tokens in the curve there is nothing to divide by, which only works if `k` is zero, too.
        _accepts(abi.encodeCall(math.curveSell, (x, 0, 0, 100, x0, 0)));
        _refuses(abi.encodeCall(math.curveSell, (x, 0, k, 100, x0, 0)), stdError.divisionError);
    }

    /// @dev These two refuse nothing that fits into their types.
    function test_valuesThatDoNotFitTheirTypes() public view {
        _accepts(abi.encodeCall(math.amount1Delta, (0, type(uint160).max, type(uint128).max, true)));
        _refuses(abi.encodeWithSelector(math.amount1Delta.selector, 1 << 160, 1, 1, false), NO_REASON);
        uint64 end = type(uint64).max;
        _accepts(abi.encodeCall(math.vested, (MAX, 0, 0, end, end - 1)));
        _refuses(abi.encodeWithSelector(math.vested.selector, 1, 0, 0, 1, 1 << 64), NO_REASON);
    }

    function _accepts(bytes memory call) private view {
        (bool ok,) = address(math).staticcall(call);
        assertTrue(ok, "refused");
    }

    /// @dev Compares the whole answer, so an empty reason has to be empty.
    function _refuses(bytes memory call, bytes memory reason) private view {
        (bool ok, bytes memory answer) = address(math).staticcall(call);
        assertFalse(ok, "accepted");
        assertEq(answer, reason);
    }
}
