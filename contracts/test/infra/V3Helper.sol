// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

interface IUniswapV3Pool {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function mint(address recipient, int24 tickLower, int24 tickUpper, uint128 amount, bytes calldata data)
        external
        returns (uint256 amount0, uint256 amount1);
    function swap(
        address recipient,
        bool zeroForOne,
        int256 amountSpecified,
        uint160 sqrtPriceLimitX96,
        bytes calldata data
    ) external returns (int256 amount0, int256 amount1);
}

/// @notice Adds liquidity to Uniswap v3 pools and swaps in them, with the caller's tokens. For test networks only.
contract V3Helper {
    using SafeERC20 for IERC20;

    /// @dev The pool that may ask for payment, and who pays. Both are zero outside a call.
    address private _pool;
    address private _payer;

    error NotThePool();

    modifier paying(address pool) {
        (_pool, _payer) = (pool, msg.sender);
        _;
        (_pool, _payer) = (address(0), address(0));
    }

    function mint(address pool, int24 lower, int24 upper, uint128 liquidity)
        external
        paying(pool)
        returns (uint256 amount0, uint256 amount1)
    {
        return IUniswapV3Pool(pool).mint(msg.sender, lower, upper, liquidity, "");
    }

    /// @notice Swaps exactly `amount`, or as much as the pool takes before `limit`.
    function swap(address pool, bool zeroForOne, uint256 amount, uint160 limit)
        external
        paying(pool)
        returns (int256 amount0, int256 amount1)
    {
        return IUniswapV3Pool(pool).swap(msg.sender, zeroForOne, int256(amount), limit, "");
    }

    function uniswapV3MintCallback(uint256 owed0, uint256 owed1, bytes calldata) external {
        _pay(owed0, owed1);
    }

    function uniswapV3SwapCallback(int256 delta0, int256 delta1, bytes calldata) external {
        _pay(delta0 > 0 ? uint256(delta0) : 0, delta1 > 0 ? uint256(delta1) : 0);
    }

    function _pay(uint256 owed0, uint256 owed1) private {
        if (msg.sender != _pool) revert NotThePool();
        if (owed0 > 0) IERC20(IUniswapV3Pool(msg.sender).token0()).safeTransferFrom(_payer, msg.sender, owed0);
        if (owed1 > 0) IERC20(IUniswapV3Pool(msg.sender).token1()).safeTransferFrom(_payer, msg.sender, owed1);
    }
}
