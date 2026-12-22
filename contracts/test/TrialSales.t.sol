// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {IPoolManager, IV4Quoter, PoolKey, Sale, SwapParams, TrialSales} from "../lens/TrialSales.sol";
import {PlainToken} from "./infra/TestTokens.sol";
import {FixedPriceHook, HostileHook, Way} from "./mocks/HostileHooks.sol";

interface IPools is IPoolManager {
    function initialize(PoolKey memory key, uint160 sqrtPrice) external returns (int24 tick);
    function sync(address currency) external;
    function settle() external payable returns (uint256 paid);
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

interface IStateView {
    function getSlot0(bytes32 id)
        external
        view
        returns (uint160 sqrtPrice, int24 tick, uint24 protocolFee, uint24 lpFee);
}

/// @notice Sells for real, as Uniswap's router does: it pays all that it owes and takes all that it's owed.
contract Router {
    error OnTop();

    receive() external payable {}

    function sell(IPools manager, Sale calldata sale) external returns (uint256 sold, uint256 paid) {
        return abi.decode(manager.unlock(abi.encode(sale)), (uint256, uint256));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        IPools manager = IPools(msg.sender);
        Sale memory sale = abi.decode(data, (Sale));
        (address input, address output) =
            sale.zeroForOne ? (sale.pool.currency0, sale.pool.currency1) : (sale.pool.currency1, sale.pool.currency0);
        uint160 limit = sale.zeroForOne ? 4295128740 : 1461446703485210103287273052203988822378723970341;
        int256 delta = manager.swap(sale.pool, SwapParams(sale.zeroForOne, -int256(uint256(sale.amount)), limit), "");
        int128 sold = sale.zeroForOne ? int128(delta >> 128) : int128(delta);
        int256 debt = _balance(manager, input);
        if (debt < 0) {
            manager.sync(input);
            PlainToken(input).transfer(address(manager), uint256(-debt));
            manager.settle();
        }
        int256 credit = _balance(manager, output);
        if (credit < 0) revert OnTop();
        if (credit > 0) manager.take(output, address(this), uint256(credit));
        return abi.encode(uint256(-int256(sold)), uint256(credit));
    }

    function _balance(IPools manager, address currency) private view returns (int256) {
        return int256(uint256(manager.exttload(keccak256(abi.encode(address(this), currency)))));
    }
}

/// @notice Runs the trial with little gas, which a test can't do by itself.
contract Runner {
    function run(bytes memory code) external returns (bytes memory) {
        address at;
        assembly ("memory-safe") {
            at := create(0, add(code, 0x20), mload(code))
        }
        require(at != address(0), "nothing came back");
        return at.code;
    }
}

/// @notice Compares trial sales in Uniswap's own contracts with real ones.
contract TrialSalesTest is Test {
    uint256 private constant GAS = 5_000_000;
    uint160 private constant ONE = 1 << 96;
    /// @dev A hook's permissions are the last 14 bits of its address.
    uint160 private constant AFTER_SWAP = (1 << 6) | (1 << 2);
    uint160 private constant BEFORE_SWAP = (1 << 7) | (1 << 3);

    enum Result {
        Untried,
        Paid,
        Dry,
        Refused,
        RanOut
    }

    IPools private manager;
    IV4Quoter private quoter;
    ILiquidityRouter private liquidity;
    IStateView private view_;
    Router private router;
    Runner private runner;
    HostileHook private hook;
    PlainToken private token;
    PlainToken private dollar;

    receive() external payable {}

    function setUp() public {
        manager = IPools(deployCode("test/artifacts/PoolManager.json", abi.encode(address(this))));
        quoter = IV4Quoter(deployCode("test/artifacts/V4Quoter.json", abi.encode(manager)));
        liquidity = ILiquidityRouter(deployCode("test/artifacts/PoolModifyLiquidityTest.json", abi.encode(manager)));
        view_ = IStateView(deployCode("test/artifacts/StateView.json", abi.encode(manager)));
        (router, runner) = (new Router(), new Runner());
        (token, dollar) = (new PlainToken("Token", "T", 18), new PlainToken("Dollar", "D", 6));
        hook = HostileHook(payable(_hookAt("hostile", AFTER_SWAP)));
        vm.etch(address(hook), address(new HostileHook(address(manager))).code);
        vm.deal(address(this), 1 << 200);
        vm.deal(address(hook), 1 << 100);
        for (uint256 i; i < 2; ++i) {
            PlainToken each = i == 0 ? token : dollar;
            each.mint(address(this), 1 << 200);
            each.mint(address(hook), 1 << 100);
            each.mint(address(router), 1 << 200);
            each.approve(address(liquidity), type(uint256).max);
        }
    }

    // ------------------------------------------------------------------ what a trial says

    function test_withoutAHookATrialPaysWhatASalePays() public {
        PoolKey memory pool = _pool(address(0), address(dollar), 3000);
        _expect(pool, 1e18, Result.Paid);
        _expect(pool, 40_000e18, Result.Paid);
        _expect(pool, 1e30, Result.Dry);
    }

    function test_paysInEther() public {
        PoolKey memory pool = _pool(address(hook), address(0), 500);
        _expect(pool, 1e18, Result.Paid);
        hook.set(Way.Give, 1e17);
        _expect(pool, 1e18, Result.Paid);
        hook.set(Way.Promise, 1e17);
        _expect(pool, 1e18, Result.Refused);
    }

    function test_believesNoPromises() public {
        PoolKey memory pool = _pool(address(hook), address(dollar), 3000);
        uint256 honest = _quote(pool, 1e18);
        hook.set(Way.Promise, 1000e18);
        // Uniswap's quoter does.
        assertEq(_quote(pool, 1e18), honest + 1000e18);
        _expect(pool, 1e18, Result.Refused);
        // Here the only open balance at the end belongs to the hook.
        hook.set(Way.PromiseAndSponsor, 1000e18);
        assertEq(_quote(pool, 1e18), honest + 1000e18);
        _expect(pool, 1e18, Result.Refused);
        // PoolManager doesn't even have that much.
        hook.set(Way.Promise, 1e36);
        _expect(pool, 1e18, Result.Refused);
        // What a hook really pays counts.
        hook.set(Way.Give, 1000e18);
        assertEq(_expect(pool, 1e18, Result.Paid), honest + 1000e18);
    }

    function test_takesNoPaymentOnTop() public {
        PoolKey memory pool = _pool(address(hook), address(dollar), 3000);
        uint256 honest = _quote(pool, 1e18);
        hook.set(Way.Keep, honest);
        assertEq(_expect(pool, 1e18, Result.Paid), 0);
        // The quoter takes the debt for a very large payment.
        hook.set(Way.Keep, honest + 1);
        assertGt(_quote(pool, 1e18), 1 << 127);
        _expect(pool, 1e18, Result.Refused);
    }

    function test_everyRefusalCounts() public {
        PoolKey memory pool = _pool(address(hook), address(dollar), 3000);
        Way[4] memory refusals = [Way.Refuse, Way.RefuseSilently, Way.RefuseLoudly, Way.AnswerWrongly];
        for (uint256 i; i < refusals.length; ++i) {
            hook.set(refusals[i], 0);
            _expect(pool, 1e18, Result.Refused);
        }
        hook.set(Way.BurnGas, 0);
        _expect(pool, 1e18, Result.RanOut);
    }

    function test_aHookMayHaveItsOwnPrice() public {
        address payable at = payable(_hookAt("fixed price", BEFORE_SWAP));
        vm.etch(at, address(new FixedPriceHook(address(manager), 250_000)).code);
        dollar.mint(at, 1e24);
        PoolKey memory pool = _key(at, address(dollar), 0);
        // The pool itself has no liquidity, and its own price says nothing.
        manager.initialize(pool, ONE * 1000);
        assertEq(_expect(pool, 4e18, Result.Paid), 1e18);
        // More than the hook has.
        _expect(pool, 5e24, Result.Refused);
    }

    /// forge-config: default.fuzz.runs = 2000
    function testFuzz_aTrialIsRight(uint256 seed, uint8 way, uint256 size, uint128 amount, uint24 fee, bool ether_)
        public
    {
        PoolKey memory pool =
            _pool(address(hook), ether_ ? address(0) : address(dollar), uint24(bound(fee, 0, 999_999)));
        hook.set(Way(bound(way, 0, uint256(type(Way).max) - 1)), bound(size, 0, 1 << (seed % 90)));
        Sale memory sale = _sale(pool, uint128(bound(amount, 1, 1 << (1 + (seed >> 128) % 126))));
        (Result result, uint256 paid) = _one(sale);
        vm.assertNotEq(uint256(result), uint256(Result.Untried));
        try router.sell(manager, sale) returns (uint256 sold, uint256 got) {
            if (sold < sale.amount) {
                assertEq(uint256(result), uint256(Result.Dry));
            } else {
                assertEq(uint256(result), uint256(Result.Paid));
                assertEq(paid, got);
            }
        } catch {
            // A hook that refuses is also asked about amounts that the pool can't take. Then both answers are right.
            assertTrue(result != Result.Paid);
        }
    }

    // ------------------------------------------------------------------ many sales at once

    function test_answersDoNotDependOnThePlaceInTheList() public {
        PoolKey memory pool = _pool(address(hook), address(dollar), 3000);
        PoolKey memory other = _pool(address(0), address(dollar), 100);
        Sale[] memory sales = new Sale[](5);
        sales[0] = _sale(pool, 1e18);
        sales[1] = _sale(other, 1e18);
        sales[2] = _sale(other, 1e30);
        sales[3] = _sale(pool, 1e18);
        sales[4] = _sale(pool, 1e18);
        // At every place the hook has the same gas, to the last unit.
        uint256 most = _mostGas(sales[0]);
        for (uint256 more; more < 2; ++more) {
            hook.set(Way.NeedGas, most + more);
            uint256[] memory words = _run(sales, GAS);
            uint256 wanted = uint256(more == 0 ? Result.Paid : Result.Refused);
            assertEq(uint256(_result(words[0])), wanted);
            assertEq(uint256(_result(words[1])), uint256(Result.Paid));
            assertEq(uint256(_result(words[2])), uint256(Result.Dry));
            assertEq(uint256(_result(words[3])), wanted);
            assertEq(uint256(_result(words[4])), wanted);
        }
    }

    function test_changesNothing() public {
        PoolKey memory pool = _pool(address(hook), address(dollar), 3000);
        hook.set(Way.Give, 5e18);
        uint256 held = dollar.balanceOf(address(manager));
        (uint160 price, int24 tick,,) = view_.getSlot0(keccak256(abi.encode(pool)));
        _one(_sale(pool, 1e22));
        (uint160 priceAfter, int24 tickAfter,,) = view_.getSlot0(keccak256(abi.encode(pool)));
        assertEq(priceAfter, price);
        assertEq(tickAfter, tick);
        assertEq(dollar.balanceOf(address(manager)), held);
        assertEq(dollar.balanceOf(address(hook)), 1 << 100);
    }

    function test_aPoolThatBurnsGasIsTriedOnce() public {
        PoolKey memory burning = _pool(address(hook), address(dollar), 3000);
        PoolKey memory other = _pool(address(0), address(dollar), 100);
        hook.set(Way.BurnGas, 0);
        Sale[] memory sales = new Sale[](12);
        for (uint256 i; i < 11; ++i) {
            sales[i] = _sale(burning, uint128(1e15 * (i + 1)));
        }
        sales[11] = _sale(other, 1e18);
        uint256 used = gasleft();
        uint256[] memory words = _run(sales, GAS);
        used -= gasleft();
        for (uint256 i; i < 11; ++i) {
            assertEq(uint256(_result(words[i])), uint256(Result.RanOut));
        }
        assertEq(uint256(_result(words[11])), uint256(Result.Paid));
        assertLt(used, 2 * GAS);
    }

    function test_noSaleIsTriedWithLessGas() public {
        PoolKey memory pool = _pool(address(hook), address(dollar), 3000);
        Sale[] memory sales = new Sale[](100);
        for (uint256 i; i < sales.length; ++i) {
            sales[i] = _sale(pool, 1e18);
        }
        // With a single unit less, the hook would refuse.
        hook.set(Way.NeedGas, _mostGas(sales[0]));
        uint256[] memory words = abi.decode(runner.run{gas: 20_000_000}(_code(sales, GAS)), (uint256[]));
        assertEq(words.length, 100);
        uint256 tried;
        while (tried < 100 && _result(words[tried]) == Result.Paid) ++tried;
        for (uint256 i = tried; i < 100; ++i) {
            assertEq(words[i], 0);
        }
        assertGt(tried, 10);
        assertLt(tried, 100);
    }

    /// @dev Nodes take at most 49,152 bytes of code that runs once, and give back at most 24,576.
    function test_fitsIntoOneCall() public {
        PoolKey memory pool = _pool(address(hook), address(dollar), 3000);
        Sale[] memory sales = new Sale[](176);
        for (uint256 i; i < sales.length; ++i) {
            sales[i] = _sale(pool, uint128(1e15 + i));
        }
        bytes memory code = _code(sales, GAS);
        assertLe(code.length, 49_152);
        assertLe(runner.run{gas: 63_000_000}(code).length, 24_576);
    }

    // ------------------------------------------------------------------ helpers

    /// @dev Checks that a trial says this, and that a real sale agrees.
    function _expect(PoolKey memory pool, uint128 amount, Result wanted) private returns (uint256 paid) {
        Sale memory sale = _sale(pool, amount);
        Result result;
        (result, paid) = _one(sale);
        assertEq(uint256(result), uint256(wanted), "what the trial says");
        uint256 state = vm.snapshotState();
        try router.sell{gas: 30_000_000}(manager, sale) returns (uint256 sold, uint256 got) {
            assertEq(sold < amount, wanted == Result.Dry, "whether all of it was sold");
            if (wanted == Result.Paid) assertEq(got, paid, "what a sale pays");
            else assertEq(uint256(wanted), uint256(Result.Dry), "a sale went through");
        } catch {
            assertTrue(wanted == Result.Refused || wanted == Result.RanOut, "a sale was refused");
        }
        vm.revertToState(state);
    }

    function _one(Sale memory sale) private returns (Result, uint256) {
        uint256 word = _run(_list(sale), GAS)[0];
        return (_result(word), uint248(word));
    }

    /// @dev The most gas that the hook can demand in this sale and still see it pay.
    function _mostGas(Sale memory sale) private returns (uint256 low) {
        uint256 high = GAS;
        while (high - low > 1) {
            uint256 middle = (low + high) / 2;
            hook.set(Way.NeedGas, middle);
            (Result result,) = _one(sale);
            if (result == Result.Paid) low = middle;
            else high = middle;
        }
    }

    function _run(Sale[] memory sales, uint256 gas_) private returns (uint256[] memory) {
        return abi.decode(runner.run(_code(sales, gas_)), (uint256[]));
    }

    function _code(Sale[] memory sales, uint256 gas_) private view returns (bytes memory) {
        return abi.encodePacked(type(TrialSales).creationCode, abi.encode(manager, quoter, gas_, sales));
    }

    function _result(uint256 word) private pure returns (Result) {
        return Result(word >> 248);
    }

    function _list(Sale memory sale) private pure returns (Sale[] memory sales) {
        sales = new Sale[](1);
        sales[0] = sale;
    }

    function _sale(PoolKey memory pool, uint128 amount) private view returns (Sale memory) {
        return Sale(pool, pool.currency0 == address(token), amount);
    }

    function _quote(PoolKey memory pool, uint128 amount) private returns (uint256 out) {
        (out,) = quoter.quoteExactInputSingle(
            IV4Quoter.QuoteExactSingleParams(pool, pool.currency0 == address(token), amount, "")
        );
    }

    function _key(address hooks, address other, uint24 fee) private view returns (PoolKey memory) {
        (address a, address b) = other < address(token) ? (other, address(token)) : (address(token), other);
        return PoolKey(a, b, fee, 60, hooks);
    }

    /// @dev A pool at the price 1, with liquidity on both sides of it.
    function _pool(address hooks, address other, uint24 fee) private returns (PoolKey memory pool) {
        pool = _key(hooks, other, fee);
        manager.initialize(pool, ONE);
        liquidity.modifyLiquidity{value: other == address(0) ? 1 << 128 : 0}(
            pool, ILiquidityRouter.ModifyLiquidityParams(-60_000, 60_000, 1e23, 0), ""
        );
    }

    function _hookAt(string memory name, uint160 permissions) private pure returns (address) {
        return address((uint160(uint256(keccak256(bytes(name)))) & ~uint160(0x3fff)) | permissions);
    }
}
