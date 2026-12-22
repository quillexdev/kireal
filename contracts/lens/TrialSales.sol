// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

struct PoolKey {
    address currency0;
    address currency1;
    uint24 fee;
    int24 tickSpacing;
    address hooks;
}

struct SwapParams {
    bool zeroForOne;
    int256 amountSpecified;
    uint160 sqrtPriceLimitX96;
}

interface IPoolManager {
    function unlock(bytes calldata data) external returns (bytes memory);
    function swap(PoolKey memory key, SwapParams memory params, bytes calldata hookData) external returns (int256 delta);
    function take(address currency, address to, uint256 amount) external;
    function exttload(bytes32 slot) external view returns (bytes32);
}

interface IV4Quoter {
    struct QuoteExactSingleParams {
        PoolKey poolKey;
        bool zeroForOne;
        uint128 exactAmount;
        bytes hookData;
    }

    function quoteExactInputSingle(QuoteExactSingleParams memory params)
        external
        returns (uint256 amountOut, uint256 gasEstimate);
}

/// @notice A sale of exactly `amount` in one pool. `zeroForOne` says whether it is currency0 that is sold.
struct Sale {
    PoolKey pool;
    bool zeroForOne;
    uint128 amount;
}

/// @title Sells in Uniswap v4 pools to see what arrives, and undoes every sale
/// @notice Nobody deploys this. Kireal sends the code along with an eth_call, so it only ever runs in the memory of a
///         node. The constructor returns one word about each sale, where a new contract's code would be.
///
///         For a pool with a hook a quote isn't enough. Uniswap's quoter stops right after the swap, before PoolManager
///         checks that nobody still owes anything, so a hook can promise it any amount. Here the seller also collects
///         the money, and nobody else may be left with an open balance. PoolManager demands the same of a real sale.
contract TrialSales {
    // What the word about a sale begins with. A sale that wasn't tried, for lack of gas, gets a zero.
    uint256 private constant PAID = 1 << 248;
    uint256 private constant DRY = 2 << 248;
    uint256 private constant REFUSED = 3 << 248;
    uint256 private constant RAN_OUT = 4 << 248;

    /// @param quoter Uniswap's quoter, which has to name the same amount.
    /// @param gasLimit What one sale may use, and its quote as well. No sale is tried with less.
    /// @param sales Those in the same pool stand together, with the smallest amount first.
    constructor(IPoolManager manager, IV4Quoter quoter, uint256 gasLimit, Sale[] memory sales) {
        address seller = address(new Seller());
        // The first call to an address costs more. Without this, a sale's place in the list would change its gas.
        assembly ("memory-safe") {
            pop(staticcall(0, manager, 0, 0, 0, 0))
            pop(staticcall(0, quoter, 0, 0, 0, 0))
        }

        uint256[] memory words = new uint256[](sales.length);
        // Whoever calls a contract keeps 1/64 of the gas, and every byte that a constructor returns costs 200.
        uint256 enough = 2 * (gasLimit + gasLimit / 63) + 32 * 200 * sales.length + 200_000;
        for (uint256 i; i < sales.length && gasleft() >= enough; ++i) {
            // Once a pool has used up the gas, its larger sales aren't tried.
            bool hopeless = i > 0 && words[i - 1] == RAN_OUT && _same(sales[i - 1].pool, sales[i].pool);
            words[i] = hopeless ? RAN_OUT : _try(manager, quoter, seller, gasLimit, sales[i]);
        }

        bytes memory answer = abi.encode(words);
        assembly ("memory-safe") {
            return(add(answer, 0x20), mload(answer))
        }
    }

    function _try(IPoolManager manager, IV4Quoter quoter, address seller, uint256 gasLimit, Sale memory sale)
        private
        returns (uint256)
    {
        (, bytes4 refusal, uint256 amount, bool ranOut) =
            _ask(seller, abi.encodeCall(Seller.sell, (manager, sale)), gasLimit);
        if (refusal == Seller.Dry.selector) return DRY;
        if (refusal == Seller.Paid.selector) {
            IV4Quoter.QuoteExactSingleParams memory params =
                IV4Quoter.QuoteExactSingleParams(sale.pool, sale.zeroForOne, sale.amount, "");
            bool answered;
            uint256 quoted;
            (answered,, quoted, ranOut) =
                _ask(address(quoter), abi.encodeCall(IV4Quoter.quoteExactInputSingle, (params)), gasLimit);
            if (answered && quoted == amount) return PAID | amount;
        }
        return ranOut ? RAN_OUT : REFUSED;
    }

    /// @dev Looks at no more than 36 bytes of the answer, because a hook can refuse with megabytes.
    /// @return answered Whether it returned something, instead of reverting.
    /// @return refusal The selector of the error, if this is one with a single word or none.
    /// @return word The first word that it returned, or the one after the selector.
    /// @return ranOut Whether it failed because it had used up its gas.
    function _ask(address to, bytes memory question, uint256 gasLimit)
        private
        returns (bool answered, bytes4 refusal, uint256 word, bool ranOut)
    {
        uint256 size;
        bytes32 start;
        uint256 used = gasleft();
        assembly ("memory-safe") {
            answered := call(gasLimit, to, 0, add(question, 0x20), mload(question), 0x00, 0x24)
            size := returndatasize()
            start := mload(0x00)
            word := mload(0x04)
        }
        used -= gasleft();
        if (answered) return (size >= 32, 0, uint256(start), false);
        if (size == 4 || size == 36) refusal = bytes4(start);
        // Every contract on the way kept its share, so a call that ran out of gas hasn't used all of it.
        else ranOut = used > gasLimit / 4 * 3;
    }

    function _same(PoolKey memory a, PoolKey memory b) private pure returns (bool) {
        return keccak256(abi.encode(a)) == keccak256(abi.encode(b));
    }
}

/// @dev Not a part of TrialSales, because PoolManager calls the seller back, and a constructor's contract has no code.
contract Seller {
    /// @dev keccak256("NonzeroDeltaCount") - 1: where PoolManager counts the open balances of all accounts.
    bytes32 private constant OPEN_BALANCES = 0x7d4b3164c6e45b97e7d87b7125a44c5828d005af88f9d751cfd78729c5d99a0b;
    // The last prices that a swap may name as its limit. Uniswap's quoter does the same.
    uint160 private constant LOWEST = 4295128740;
    uint160 private constant HIGHEST = 1461446703485210103287273052203988822378723970341;

    /// @notice The sale went through and paid this much. Reverting with it is what undoes the sale.
    error Paid(uint256 amount);
    /// @notice The pool couldn't take all of the tokens.
    error Dry();
    /// @notice The sale would cost something on top, or somebody else would still owe something.
    error Unsettled();

    receive() external payable {}

    /// @notice Always reverts.
    function sell(IPoolManager manager, Sale calldata sale) external {
        manager.unlock(abi.encode(sale));
    }

    /// @notice Some hooks ask the router for whom it swaps.
    function msgSender() external view returns (address) {
        return address(this);
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        IPoolManager manager = IPoolManager(msg.sender);
        Sale memory sale = abi.decode(data, (Sale));
        (PoolKey memory pool, bool zeroForOne) = (sale.pool, sale.zeroForOne);
        int256 amount = int256(uint256(sale.amount));
        int256 delta = manager.swap(pool, SwapParams(zeroForOne, -amount, zeroForOne ? LOWEST : HIGHEST), "");
        (int128 sold, int128 got) = (int128(delta >> 128), int128(delta));
        if (!zeroForOne) (sold, got) = (got, sold);
        if (sold != -amount) revert Dry();
        if (got < 0) revert Unsettled();
        uint256 paid = uint256(int256(got));
        manager.take(zeroForOne ? pool.currency1 : pool.currency0, address(this), paid);
        // What the seller owes now are the tokens. Nobody has to hand them over in a trial.
        uint256 own = _open(manager, pool.currency0) + _open(manager, pool.currency1);
        if (uint256(manager.exttload(OPEN_BALANCES)) != own) revert Unsettled();
        revert Paid(paid);
    }

    /// @dev 1 if the seller has an open balance in this currency.
    function _open(IPoolManager manager, address currency) private view returns (uint256) {
        return manager.exttload(keccak256(abi.encode(address(this), currency))) == 0 ? 0 : 1;
    }
}
