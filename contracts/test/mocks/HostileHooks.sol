// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {PoolKey, SwapParams} from "../../lens/TrialSales.sol";

interface IHookManager {
    function take(address currency, address to, uint256 amount) external;
    function mint(address to, uint256 id, uint256 amount) external;
    function sync(address currency) external;
    function settle() external payable returns (uint256 paid);
    function settleFor(address recipient) external payable returns (uint256 paid);
}

interface IHookToken {
    function transfer(address to, uint256 amount) external returns (bool);
}

/// @notice What a hook does after a swap.
enum Way {
    Watch,
    Refuse,
    RefuseSilently,
    RefuseLoudly,
    BurnGas,
    AnswerWrongly,
    // Gives the seller more, and pays for it.
    Give,
    // Only says that the seller gets more.
    Promise,
    // Pays what the seller owes instead, so that the only open balance is its own.
    PromiseAndSponsor,
    // Keeps a fixed amount, also if the sale pays less.
    Keep,
    // Refuses if it has less gas than this amount.
    NeedGas
}

/// @notice Does one of these things in `afterSwap`, for exact inputs only. Its address needs the bits 6 and 2.
contract HostileHook {
    error Closed();

    IHookManager private immutable _manager;
    Way public way;
    uint256 public amount;

    constructor(address manager) {
        _manager = IHookManager(manager);
    }

    receive() external payable {}

    function set(Way way_, uint256 amount_) external {
        (way, amount) = (way_, amount_);
    }

    function afterSwap(address seller, PoolKey calldata key, SwapParams calldata params, int256, bytes calldata)
        external
        returns (bytes4, int128)
    {
        (address input, address output) =
            params.zeroForOne ? (key.currency0, key.currency1) : (key.currency1, key.currency0);
        (Way chosen, uint256 size) = (way, amount);
        int128 kept;
        if (chosen == Way.Refuse || (chosen == Way.NeedGas && gasleft() < size)) revert Closed();
        if (chosen == Way.RefuseSilently) revert();
        if (chosen == Way.RefuseLoudly) {
            assembly ("memory-safe") {
                revert(0, 300000)
            }
        }
        if (chosen == Way.BurnGas) {
            assembly ("memory-safe") {
                invalid()
            }
        }
        if (chosen == Way.AnswerWrongly) return (0xdeadbeef, 0);
        if (chosen == Way.Give) _pay(output, size, address(this));
        if (chosen == Way.PromiseAndSponsor) _pay(input, uint256(-params.amountSpecified), seller);
        if (chosen == Way.Give || chosen == Way.Promise || chosen == Way.PromiseAndSponsor) {
            kept = -int128(int256(size));
        }
        if (chosen == Way.Keep) {
            _manager.take(output, address(this), size);
            kept = int128(int256(size));
        }
        return (HostileHook.afterSwap.selector, kept);
    }

    function _pay(address currency, uint256 size, address account) private {
        _manager.sync(currency);
        if (currency == address(0)) {
            _manager.settleFor{value: size}(account);
        } else {
            IHookToken(currency).transfer(address(_manager), size);
            _manager.settleFor(account);
        }
    }
}

/// @notice Swaps at its own price and with its own money, and never uses the pool's liquidity. Its address needs the
///         bits 7 and 3.
contract FixedPriceHook {
    IHookManager private immutable _manager;
    uint256 private immutable _outPerMillion;

    constructor(address manager, uint256 outPerMillion) {
        (_manager, _outPerMillion) = (IHookManager(manager), outPerMillion);
    }

    receive() external payable {}

    function beforeSwap(address, PoolKey calldata key, SwapParams calldata params, bytes calldata)
        external
        returns (bytes4, int256 delta, uint24)
    {
        (address input, address output) =
            params.zeroForOne ? (key.currency0, key.currency1) : (key.currency1, key.currency0);
        uint256 amount = uint256(-params.amountSpecified);
        uint256 out = amount * _outPerMillion / 1_000_000;
        _manager.mint(address(this), uint160(input), amount);
        _manager.sync(output);
        if (output == address(0)) {
            _manager.settle{value: out}();
        } else {
            IHookToken(output).transfer(address(_manager), out);
            _manager.settle();
        }
        // The upper half is about the input, and the lower one about the output.
        delta = (int256(amount) << 128) | int256(uint256(uint128(-int128(int256(out)))));
        return (FixedPriceHook.beforeSwap.selector, delta, 0);
    }
}
