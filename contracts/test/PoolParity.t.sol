// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {CountingHook, PoolKey, SwapParams} from "./infra/TestHooks.sol";
import {PlainToken} from "./infra/TestTokens.sol";
import {V3Helper} from "./infra/V3Helper.sol";

interface IV3Factory {
    function createPool(address a, address b, uint24 fee) external returns (address);
    function enableFeeAmount(uint24 fee, int24 spacing) external;
    function feeAmountTickSpacing(uint24 fee) external view returns (int24);
}

interface IV3Pool {
    function initialize(uint160 sqrtPrice) external;
    function setFeeProtocol(uint8 fee0, uint8 fee1) external;
    function liquidity() external view returns (uint128);
    function slot0() external view returns (uint160 sqrtPrice, int24 tick, uint16, uint16, uint16, uint8, bool);
}

interface IQuoterV2 {
    struct QuoteExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint256 amountIn;
        uint24 fee;
        uint160 sqrtPriceLimitX96;
    }

    function quoteExactInputSingle(QuoteExactInputSingleParams memory params)
        external
        returns (uint256 amountOut, uint160 sqrtPriceAfter, uint32 ticksCrossed, uint256 gasEstimate);
}

interface IPoolManager {
    function initialize(PoolKey memory key, uint160 sqrtPrice) external returns (int24 tick);
    function setProtocolFeeController(address controller) external;
    function setProtocolFee(PoolKey memory key, uint24 fee) external;
}

interface IStateView {
    function getSlot0(bytes32 id)
        external
        view
        returns (uint160 sqrtPrice, int24 tick, uint24 protocolFee, uint24 lpFee);
    function getLiquidity(bytes32 id) external view returns (uint128);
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

interface ILiquidityRouter {
    struct ModifyLiquidityParams {
        int24 tickLower;
        int24 tickUpper;
        int256 liquidityDelta;
        bytes32 salt;
    }

    function modifyLiquidity(PoolKey memory key, ModifyLiquidityParams memory params, bytes memory hookData)
        external
        payable
        returns (int256 delta);
}

interface ISwapRouter {
    struct TestSettings {
        bool takeClaims;
        bool settleUsingBurn;
    }

    function swap(PoolKey memory key, SwapParams memory params, TestSettings memory settings, bytes memory hookData)
        external
        payable
        returns (int256 delta);
}

/// @notice Builds the random pools of script/parity-cases.mjs in Uniswap's own contracts, sells into them and compares
///         every amount, price, tick and liquidity with the engine's.
abstract contract PoolParity is Test {
    uint160 internal constant MIN_LIMIT = 4295128740;
    uint160 internal constant MAX_LIMIT = 1461446703485210103287273052203988822378723970341;

    struct Pool {
        uint24 fee;
        int24 spacing;
        uint160 sqrtPrice;
        uint256 protocol0;
        uint256 protocol1;
        bool native;
        bool counting;
    }

    struct Sale {
        bool zeroForOne;
        uint256 amount;
        uint256 used;
        uint256 out;
        uint160 sqrtPrice;
        int24 tick;
        uint128 liquidity;
    }

    struct Answer {
        uint256 used;
        uint256 out;
        uint160 sqrtPrice;
        int24 tick;
        uint128 liquidity;
    }

    uint256 internal poolCount;
    uint256 internal saleCount;

    function _create(Pool memory pool) internal virtual;
    function _mint(int24 lower, int24 upper, uint128 liquidity) internal virtual;
    function _sell(bool zeroForOne, uint256 amount) internal virtual returns (Answer memory);
    function _quote(bool zeroForOne, uint256 amount) internal virtual returns (uint256 out);

    function _run(string memory name) internal {
        bytes memory file = vm.readFileBinary(string.concat("../engine/vectors/random/pools-", name, ".bin"));
        uint256 at = 32;
        uint256 pools;
        (pools, at) = _next(file, at);
        for (uint256 i; i < pools; ++i) {
            at = _runOne(file, at, i);
        }
        assertEq(at, file.length + 32, "the file has another shape");
        assertEq(poolCount, 50);
        assertGe(saleCount, 80);
        emit log_named_uint("pools", poolCount);
        emit log_named_uint("sales", saleCount);
    }

    function _runOne(bytes memory file, uint256 at, uint256 index) private returns (uint256) {
        Pool memory pool;
        uint256 v;
        (v, at) = _next(file, at);
        pool.fee = uint24(v);
        (v, at) = _next(file, at);
        pool.spacing = int24(int256(v));
        (v, at) = _next(file, at);
        pool.sqrtPrice = uint160(v);
        (pool.protocol0, at) = _next(file, at);
        (pool.protocol1, at) = _next(file, at);
        (v, at) = _next(file, at);
        pool.native = v == 1;
        (v, at) = _next(file, at);
        pool.counting = v == 1;
        _create(pool);
        ++poolCount;

        uint256 count;
        (count, at) = _next(file, at);
        for (uint256 i; i < count; ++i) {
            uint256 lower;
            uint256 upper;
            (lower, at) = _next(file, at);
            (upper, at) = _next(file, at);
            (v, at) = _next(file, at);
            _mint(int24(int256(lower)), int24(int256(upper)), uint128(v));
        }
        (count, at) = _next(file, at);
        for (uint256 i; i < count; ++i) {
            Sale memory sale;
            (sale, at) = _sale(file, at);
            _check(sale, string.concat("pool ", vm.toString(index), ", sale ", vm.toString(i)));
        }
        return at;
    }

    function _check(Sale memory sale, string memory where) private {
        // The chain check asks Uniswap's quoter for what was sold, before the sale changes the pool.
        if (sale.used > 0) {
            assertEq(_quote(sale.zeroForOne, sale.used), sale.out, string.concat("the quote differs in ", where));
        }
        Answer memory a = _sell(sale.zeroForOne, sale.amount);
        assertEq(a.used, sale.used, string.concat("the amount sold differs in ", where));
        assertEq(a.out, sale.out, string.concat("the output differs in ", where));
        assertEq(a.sqrtPrice, sale.sqrtPrice, string.concat("the price differs in ", where));
        assertEq(a.tick, sale.tick, string.concat("the tick differs in ", where));
        assertEq(a.liquidity, sale.liquidity, string.concat("the liquidity differs in ", where));
        ++saleCount;
    }

    function _sale(bytes memory file, uint256 at) private pure returns (Sale memory sale, uint256) {
        uint256 v;
        (v, at) = _next(file, at);
        sale.zeroForOne = v == 1;
        (sale.amount, at) = _next(file, at);
        (sale.used, at) = _next(file, at);
        (sale.out, at) = _next(file, at);
        (v, at) = _next(file, at);
        sale.sqrtPrice = uint160(v);
        (v, at) = _next(file, at);
        sale.tick = int24(int256(v));
        (v, at) = _next(file, at);
        sale.liquidity = uint128(v);
        return (sale, at);
    }

    function _next(bytes memory file, uint256 at) private pure returns (uint256 value, uint256) {
        assertLe(at + 32, file.length + 32, "the file ends too early");
        assembly ("memory-safe") {
            value := mload(add(file, at))
        }
        return (value, at + 32);
    }

    function _tokens() internal returns (PlainToken a, PlainToken b) {
        (a, b) = (new PlainToken("A", "A", 18), new PlainToken("B", "B", 18));
        if (address(a) > address(b)) (a, b) = (b, a);
        a.mint(address(this), 1 << 250);
        b.mint(address(this), 1 << 250);
    }
}

abstract contract V3Parity is PoolParity {
    IV3Factory private factory;
    IQuoterV2 private quoter;
    V3Helper private helper;
    IV3Pool private pool;
    PlainToken private token0;
    PlainToken private token1;
    uint24 private fee;

    function setUp() public {
        factory = IV3Factory(deployCode("test/artifacts/UniswapV3Factory.json"));
        quoter = IQuoterV2(deployCode("test/artifacts/QuoterV2.json", abi.encode(factory, address(1))));
        helper = new V3Helper();
    }

    function _create(Pool memory p) internal override {
        (token0, token1) = _tokens();
        token0.approve(address(helper), type(uint256).max);
        token1.approve(address(helper), type(uint256).max);
        if (factory.feeAmountTickSpacing(p.fee) == 0) factory.enableFeeAmount(p.fee, p.spacing);
        assertEq(factory.feeAmountTickSpacing(p.fee), p.spacing);
        fee = p.fee;
        pool = IV3Pool(factory.createPool(address(token0), address(token1), p.fee));
        pool.initialize(p.sqrtPrice);
        if (p.protocol0 != 0) pool.setFeeProtocol(uint8(p.protocol0), uint8(p.protocol1));
    }

    function _mint(int24 lower, int24 upper, uint128 liquidity) internal override {
        helper.mint(address(pool), lower, upper, liquidity);
    }

    function _sell(bool zeroForOne, uint256 amount) internal override returns (Answer memory a) {
        (PlainToken tokenIn, PlainToken tokenOut) = zeroForOne ? (token0, token1) : (token1, token0);
        (uint256 inBefore, uint256 outBefore) = (tokenIn.balanceOf(address(this)), tokenOut.balanceOf(address(this)));
        helper.swap(address(pool), zeroForOne, amount, zeroForOne ? MIN_LIMIT : MAX_LIMIT);
        a.used = inBefore - tokenIn.balanceOf(address(this));
        a.out = tokenOut.balanceOf(address(this)) - outBefore;
        (a.sqrtPrice, a.tick,,,,,) = pool.slot0();
        a.liquidity = pool.liquidity();
    }

    function _quote(bool zeroForOne, uint256 amount) internal override returns (uint256 out) {
        (address tokenIn, address tokenOut) =
            zeroForOne ? (address(token0), address(token1)) : (address(token1), address(token0));
        (out,,,) =
            quoter.quoteExactInputSingle(IQuoterV2.QuoteExactInputSingleParams(tokenIn, tokenOut, amount, fee, 0));
    }
}

abstract contract V4Parity is PoolParity {
    IPoolManager private manager;
    IStateView private view_;
    IV4Quoter private quoter;
    ILiquidityRouter private liquidityRouter;
    ISwapRouter private swapRouter;
    CountingHook private hook;
    PoolKey private key;
    bytes32 private id;
    uint256 private salt;

    receive() external payable {}

    function setUp() public {
        manager = IPoolManager(deployCode("test/artifacts/PoolManager.json", abi.encode(address(this))));
        view_ = IStateView(deployCode("test/artifacts/StateView.json", abi.encode(manager)));
        quoter = IV4Quoter(deployCode("test/artifacts/V4Quoter.json", abi.encode(manager)));
        liquidityRouter =
            ILiquidityRouter(deployCode("test/artifacts/PoolModifyLiquidityTest.json", abi.encode(manager)));
        swapRouter = ISwapRouter(deployCode("test/artifacts/PoolSwapTest.json", abi.encode(manager)));
        manager.setProtocolFeeController(address(this));
        // Uniswap reads a hook's permissions from its address. This one may only look at finished swaps.
        hook = CountingHook(address((uint160(uint256(keccak256("counting hook"))) & ~uint160(0x3fff)) | (1 << 6)));
        vm.etch(address(hook), address(new CountingHook()).code);
        vm.deal(address(this), 1 << 200);
    }

    function _create(Pool memory p) internal override {
        (PlainToken a, PlainToken b) = _tokens();
        address[2] memory routers = [address(liquidityRouter), address(swapRouter)];
        for (uint256 i; i < 2; ++i) {
            a.approve(routers[i], type(uint256).max);
            b.approve(routers[i], type(uint256).max);
        }
        address hooks = p.counting ? address(hook) : address(0);
        key = PoolKey(p.native ? address(0) : address(a), address(b), p.fee, p.spacing, hooks);
        id = keccak256(abi.encode(key));
        manager.initialize(key, p.sqrtPrice);
        if (p.protocol0 + p.protocol1 != 0) {
            manager.setProtocolFee(key, uint24(p.protocol0 | (p.protocol1 << 12)));
        }
    }

    function _mint(int24 lower, int24 upper, uint128 liquidity) internal override {
        ILiquidityRouter.ModifyLiquidityParams memory params =
            ILiquidityRouter.ModifyLiquidityParams(lower, upper, int256(uint256(liquidity)), bytes32(++salt));
        liquidityRouter.modifyLiquidity{value: key.currency0 == address(0) ? 1 << 128 : 0}(key, params, "");
    }

    function _sell(bool zeroForOne, uint256 amount) internal override returns (Answer memory a) {
        (address tokenIn, address tokenOut) =
            zeroForOne ? (key.currency0, key.currency1) : (key.currency1, key.currency0);
        (uint256 inBefore, uint256 outBefore) = (_balance(tokenIn), _balance(tokenOut));
        uint256 swaps = hook.swaps();
        SwapParams memory params = SwapParams(zeroForOne, -int256(amount), zeroForOne ? MIN_LIMIT : MAX_LIMIT);
        swapRouter.swap{value: tokenIn == address(0) ? amount : 0}(
            key, params, ISwapRouter.TestSettings(false, false), ""
        );
        assertEq(hook.swaps(), swaps + (key.hooks == address(0) ? 0 : 1), "the hook wasn't called");
        a.used = inBefore - _balance(tokenIn);
        a.out = _balance(tokenOut) - outBefore;
        (a.sqrtPrice, a.tick,,) = view_.getSlot0(id);
        a.liquidity = view_.getLiquidity(id);
    }

    function _quote(bool zeroForOne, uint256 amount) internal override returns (uint256 out) {
        (out,) = quoter.quoteExactInputSingle(IV4Quoter.QuoteExactSingleParams(key, zeroForOne, uint128(amount), ""));
    }

    function _balance(address currency) private view returns (uint256) {
        return currency == address(0) ? address(this).balance : PlainToken(currency).balanceOf(address(this));
    }
}

contract V3ParityPart1Test is V3Parity {
    function test_v3() public {
        _run("v3-1");
    }
}

contract V3ParityPart2Test is V3Parity {
    function test_v3() public {
        _run("v3-2");
    }
}

contract V3ParityPart3Test is V3Parity {
    function test_v3() public {
        _run("v3-3");
    }
}

contract V3ParityPart4Test is V3Parity {
    function test_v3() public {
        _run("v3-4");
    }
}

contract V4ParityPart1Test is V4Parity {
    function test_v4() public {
        _run("v4-1");
    }

    /// @dev Reports leave these pools out. The engine only knows fees below 100%.
    function test_aFeeOf100PercentPaysNothing() public {
        _create(Pool(1_000_000, 60, 1 << 96, 0, 0, false, false));
        _mint(-600, 600, 1e18);
        Answer memory a = _sell(true, 1e18);
        assertEq(a.used, 1e18);
        assertEq(a.out, 0);
        assertEq(a.sqrtPrice, 1 << 96);
        // The protocol's fee can also lift an almost complete fee to 100%.
        _create(Pool(999_999, 60, 1 << 96, 1000, 1000, false, false));
        _mint(-600, 600, 1e18);
        a = _sell(false, 1e18);
        assertEq(a.used, 1e18);
        assertEq(a.out, 0);
    }
}

contract V4ParityPart2Test is V4Parity {
    function test_v4() public {
        _run("v4-2");
    }
}

contract V4ParityPart3Test is V4Parity {
    function test_v4() public {
        _run("v4-3");
    }
}

contract V4ParityPart4Test is V4Parity {
    function test_v4() public {
        _run("v4-4");
    }
}
