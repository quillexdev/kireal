// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {stdError, Test, Vm} from "forge-std/Test.sol";
import {KirealLocks} from "../src/KirealLocks.sol";
import {KirealMath} from "../src/KirealMath.sol";
import {FeeToken, NoReturnToken, PlainToken} from "./infra/TestTokens.sol";
import {
    CallbackToken,
    FalseToken,
    ITokenHooks,
    LateFeeToken,
    LimitedToken,
    SeizableToken,
    ShareToken,
    SilentToken,
    SurchargeToken,
    TestNft,
    YesToken
} from "./mocks/HostileTokens.sol";

abstract contract LocksBase is Test {
    uint64 internal constant NOW = 1_800_000_000;
    KirealLocks internal locks;
    PlainToken internal token;
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal carol = makeAddr("carol");
    address internal stranger = makeAddr("stranger");

    function setUp() public virtual {
        vm.warp(NOW);
        locks = new KirealLocks();
        token = new PlainToken("Token", "TKN", 18);
        token.mint(alice, 1e30);
        vm.prank(alice);
        token.approve(address(locks), type(uint256).max);
    }

    /// @dev 1,000 tokens for bob over 1,000 hours, with a cliff after 100 hours.
    function _schedule() internal view returns (KirealLocks.Schedule memory) {
        return KirealLocks.Schedule({
            beneficiary: bob,
            amount: 1000e18,
            start: NOW,
            cliff: NOW + 100 hours,
            duration: 1000 hours,
            transferable: true
        });
    }

    function _create(KirealLocks.Schedule memory s) internal returns (uint256) {
        vm.prank(alice);
        return locks.create(address(token), _one(s));
    }

    function _one(KirealLocks.Schedule memory s) internal pure returns (KirealLocks.Schedule[] memory list) {
        list = new KirealLocks.Schedule[](1);
        list[0] = s;
    }

    function _ids(uint256 a, uint256 b) internal pure returns (uint256[] memory ids) {
        ids = new uint256[](2);
        (ids[0], ids[1]) = (a, b);
    }
}

contract KirealLocksCreateTest is LocksBase {
    function test_constants() public view {
        assertEq(locks.VERSION(), 1);
        assertEq(locks.MAX_BATCH(), 100);
        assertEq(locks.MIN_DURATION(), 3600);
        assertEq(locks.MAX_DURATION(), 315_360_000);
        assertEq(locks.MAX_PAST_START(), 31_536_000);
        assertEq(locks.lockCount(), 0);
    }

    function test_createsOneLock() public {
        KirealLocks.Schedule memory s = _schedule();
        vm.expectEmit(address(locks));
        emit KirealLocks.LockCreated(1, address(token), bob, alice, s.amount, s.start, s.cliff, s.duration, true);
        assertEq(_create(s), 1);

        KirealLocks.Lock memory l = locks.getLock(1);
        assertEq(l.token, address(token));
        assertEq(l.start, s.start);
        assertEq(l.beneficiary, bob);
        assertEq(l.cliff, s.cliff);
        assertEq(l.creator, alice);
        assertEq(l.duration, s.duration);
        assertTrue(l.transferable);
        assertEq(l.total, s.amount);
        assertEq(l.released, 0);
        assertEq(locks.lockCount(), 1);
        assertEq(locks.lockedOf(address(token)), s.amount);
        assertEq(locks.pendingBeneficiary(1), address(0));
        assertEq(token.balanceOf(address(locks)), s.amount);
        assertEq(token.balanceOf(alice), 1e30 - s.amount);
    }

    function test_createsAHundredLocks() public {
        KirealLocks.Schedule[] memory list = new KirealLocks.Schedule[](100);
        uint256 sum;
        for (uint256 i; i < 100; ++i) {
            list[i] = _schedule();
            list[i].amount = (i + 1) * 1e18;
            list[i].beneficiary = address(uint160(0x1000 + i));
            list[i].transferable = i % 2 == 0;
            sum += list[i].amount;
        }
        _create(_schedule());
        vm.recordLogs();
        vm.prank(alice);
        assertEq(locks.create(address(token), list), 2);
        // One event for each lock and one for the transfer.
        assertEq(vm.getRecordedLogs().length, 101);
        assertEq(locks.lockCount(), 101);
        assertEq(locks.lockedOf(address(token)), sum + 1000e18);
        assertEq(token.balanceOf(address(locks)), sum + 1000e18);
        for (uint256 i; i < 100; ++i) {
            KirealLocks.Lock memory l = locks.getLock(i + 2);
            assertEq(l.beneficiary, list[i].beneficiary);
            assertEq(l.total, list[i].amount);
            assertEq(l.transferable, list[i].transferable);
        }
    }

    function test_refusesBatchSizes() public {
        vm.startPrank(alice);
        vm.expectRevert(KirealLocks.InvalidBatch.selector);
        locks.create(address(token), new KirealLocks.Schedule[](0));
        KirealLocks.Schedule[] memory list = new KirealLocks.Schedule[](101);
        for (uint256 i; i < 101; ++i) {
            list[i] = _schedule();
        }
        vm.expectRevert(KirealLocks.InvalidBatch.selector);
        locks.create(address(token), list);
        vm.stopPrank();
    }

    function _expectInvalid(KirealLocks.Schedule memory bad) private {
        KirealLocks.Schedule[] memory list = new KirealLocks.Schedule[](4);
        (list[0], list[1], list[2], list[3]) = (_schedule(), _schedule(), bad, _schedule());
        vm.expectRevert(abi.encodeWithSelector(KirealLocks.InvalidSchedule.selector, 2));
        vm.prank(alice);
        locks.create(address(token), list);
        // One wrong schedule undoes the whole batch.
        assertEq(locks.lockCount(), 0);
        assertEq(locks.lockedOf(address(token)), 0);
        assertEq(token.balanceOf(address(locks)), 0);
    }

    function test_refusesWrongSchedules() public {
        KirealLocks.Schedule memory s = _schedule();
        s.beneficiary = address(0);
        _expectInvalid(s);
        s = _schedule();
        s.beneficiary = address(locks);
        _expectInvalid(s);
        s = _schedule();
        s.amount = 0;
        _expectInvalid(s);
        s = _schedule();
        (s.cliff, s.duration) = (s.start, 1 hours - 1);
        _expectInvalid(s);
        s = _schedule();
        s.duration = 3650 days + 1;
        _expectInvalid(s);
        s = _schedule();
        (s.start, s.cliff) = (NOW - 365 days - 1, NOW - 365 days);
        _expectInvalid(s);
        s = _schedule();
        (s.start, s.cliff) = (NOW + 3650 days + 1, NOW + 3650 days + 1);
        _expectInvalid(s);
        s = _schedule();
        s.cliff = s.start - 1;
        _expectInvalid(s);
        s = _schedule();
        s.cliff = s.start + s.duration + 1;
        _expectInvalid(s);
        s = _schedule();
        (s.start, s.cliff) = (type(uint64).max, type(uint64).max);
        _expectInvalid(s);
    }

    function test_acceptsEveryLimit() public {
        KirealLocks.Schedule memory s = _schedule();
        (s.start, s.cliff, s.duration) = (NOW - 365 days, NOW - 365 days, 1 hours);
        _create(s);
        (s.start, s.cliff, s.duration) = (NOW + 3650 days, NOW + 7300 days, 3650 days);
        _create(s);
        s.amount = 1;
        _create(s);
        assertEq(locks.lockCount(), 3);
        // The furthest date that a lock can have.
        assertEq(locks.vestedAt(2, NOW + 7300 days - 1), 0);
        assertEq(locks.vestedAt(2, NOW + 7300 days), s.amount * 1000e18);
        assertEq(locks.vestedAt(2, type(uint64).max), 1000e18);
    }

    function test_refusesAnAccountWithoutCode() public {
        vm.expectRevert(KirealLocks.UnsupportedToken.selector);
        locks.create(stranger, _one(_schedule()));
    }

    function test_refusesATokenThatChargesAFee() public {
        FeeToken fee = new FeeToken();
        fee.mint(alice, 1e24);
        vm.startPrank(alice);
        fee.approve(address(locks), type(uint256).max);
        vm.expectRevert(KirealLocks.UnsupportedToken.selector);
        locks.create(address(fee), _one(_schedule()));
        vm.stopPrank();
        assertEq(fee.balanceOf(alice), 1e24);
        assertEq(fee.balanceOf(address(locks)), 0);
        assertEq(locks.lockedOf(address(fee)), 0);
    }

    function test_acceptsATokenThatReturnsNothing() public {
        NoReturnToken old = new NoReturnToken();
        old.mint(alice, 1000e18);
        vm.startPrank(alice);
        old.approve(address(locks), 1000e18);
        locks.create(address(old), _one(_schedule()));
        vm.stopPrank();
        vm.warp(NOW + 1000 hours);
        locks.release(1);
        assertEq(old.balanceOf(bob), 1000e18);
        assertEq(old.balanceOf(address(locks)), 0);
    }

    function test_refusesATokenThatReturnsFalse() public {
        FalseToken bad = new FalseToken();
        bad.mint(alice, 1e24);
        bad.setBroken(true);
        vm.startPrank(alice);
        bad.approve(address(locks), type(uint256).max);
        vm.expectRevert(abi.encodeWithSelector(SafeERC20.SafeERC20FailedOperation.selector, address(bad)));
        locks.create(address(bad), _one(_schedule()));
        vm.stopPrank();
    }

    function test_needsAnApproval() public {
        token.mint(stranger, 1e24);
        vm.prank(stranger);
        vm.expectRevert(
            abi.encodeWithSelector(IERC20Errors.ERC20InsufficientAllowance.selector, address(locks), 0, 1000e18)
        );
        locks.create(address(token), _one(_schedule()));
    }

    function test_refusesASumThatOverflows() public {
        KirealLocks.Schedule[] memory list = new KirealLocks.Schedule[](2);
        (list[0], list[1]) = (_schedule(), _schedule());
        list[0].amount = type(uint256).max;
        vm.prank(alice);
        vm.expectRevert(stdError.arithmeticError);
        locks.create(address(token), list);
    }

    function test_takesNoEth() public {
        vm.deal(address(this), 1 ether);
        (bool ok,) = address(locks).call{value: 1}("");
        assertFalse(ok);
    }
}

contract KirealLocksReleaseTest is LocksBase {
    KirealMath private math = new KirealMath();

    function test_followsTheScheduleToTheSecond() public {
        KirealLocks.Schedule memory s = _schedule();
        _create(s);
        uint64 end = s.start + s.duration;
        uint64[9] memory times =
            [s.start - 1, s.start, s.start + 1, s.cliff - 1, s.cliff, s.cliff + 1, end - 1, end, end + 1];
        for (uint256 i; i < times.length; ++i) {
            uint256 expected = math.vested(s.amount, s.start, s.cliff, s.duration, times[i]);
            assertEq(locks.vestedAt(1, times[i]), expected);
        }
        assertEq(locks.vestedAt(1, s.cliff - 1), 0);
        assertEq(locks.vestedAt(1, s.cliff), 100e18);
        assertLt(locks.vestedAt(1, end - 1), 1000e18);
        assertEq(locks.vestedAt(1, end), 1000e18);
    }

    function test_anyoneCanReleaseToTheBeneficiary() public {
        _create(_schedule());
        vm.warp(NOW + 100 hours - 1);
        assertEq(locks.releasable(1), 0);
        vm.expectRevert(KirealLocks.NothingToRelease.selector);
        locks.release(1);

        vm.warp(NOW + 100 hours);
        assertEq(locks.releasable(1), 100e18);
        vm.expectEmit(address(locks));
        emit KirealLocks.LockReleased(1, bob, 100e18);
        vm.prank(stranger);
        assertEq(locks.release(1), 100e18);
        assertEq(token.balanceOf(bob), 100e18);
        assertEq(token.balanceOf(stranger), 0);
        assertEq(locks.getLock(1).released, 100e18);
        assertEq(locks.lockedOf(address(token)), 900e18);

        // Twice in the same second gives nothing.
        vm.expectRevert(KirealLocks.NothingToRelease.selector);
        locks.release(1);

        vm.warp(NOW + 550 hours);
        assertEq(locks.release(1), 450e18);
        vm.warp(NOW + 5000 hours);
        assertEq(locks.release(1), 450e18);
        assertEq(token.balanceOf(bob), 1000e18);
        assertEq(token.balanceOf(address(locks)), 0);
        assertEq(locks.lockedOf(address(token)), 0);
        assertEq(locks.getLock(1).released, 1000e18);
        vm.expectRevert(KirealLocks.NothingToRelease.selector);
        locks.release(1);
    }

    function test_releasesManyAndSkipsTheRest() public {
        _create(_schedule());
        KirealLocks.Schedule memory later = _schedule();
        (later.start, later.cliff, later.beneficiary) = (NOW + 200 hours, NOW + 200 hours, carol);
        _create(later);
        vm.warp(NOW + 100 hours);
        assertEq(locks.releaseMany(_ids(1, 2)), 1);
        assertEq(token.balanceOf(bob), 100e18);
        assertEq(token.balanceOf(carol), 0);
        vm.expectRevert(KirealLocks.NothingToRelease.selector);
        locks.releaseMany(_ids(1, 2));

        // Naming a lock twice doesn't pay twice.
        vm.warp(NOW + 300 hours);
        assertEq(locks.releaseMany(_ids(1, 1)), 1);
        assertEq(token.balanceOf(bob), 300e18);
        assertEq(locks.releaseMany(_ids(2, 1)), 1);
        assertEq(token.balanceOf(carol), 100e18);
    }

    function test_refusesWrongBatches() public {
        _create(_schedule());
        vm.expectRevert(KirealLocks.InvalidBatch.selector);
        locks.releaseMany(new uint256[](0));
        vm.expectRevert(KirealLocks.InvalidBatch.selector);
        locks.releaseMany(new uint256[](101));
        vm.warp(NOW + 100 hours);
        vm.expectRevert(KirealLocks.UnknownLock.selector);
        locks.releaseMany(_ids(1, 2));
        assertEq(token.balanceOf(bob), 0);
    }

    function test_releasesAHundred() public {
        uint256[] memory ids = new uint256[](100);
        KirealLocks.Schedule[] memory list = new KirealLocks.Schedule[](100);
        for (uint256 i; i < 100; ++i) {
            (ids[i], list[i]) = (i + 1, _schedule());
        }
        vm.prank(alice);
        locks.create(address(token), list);
        vm.warp(NOW + 500 hours);
        assertEq(locks.releaseMany(ids), 100);
        assertEq(token.balanceOf(bob), 50_000e18);
    }

    function test_unknownLocks() public {
        _create(_schedule());
        for (uint256 id; id <= 2; id += 2) {
            vm.expectRevert(KirealLocks.UnknownLock.selector);
            locks.release(id);
            vm.expectRevert(KirealLocks.UnknownLock.selector);
            locks.getLock(id);
            vm.expectRevert(KirealLocks.UnknownLock.selector);
            locks.vestedAt(id, NOW);
            vm.expectRevert(KirealLocks.UnknownLock.selector);
            locks.releasable(id);
            vm.expectRevert(KirealLocks.UnknownLock.selector);
            locks.transferBeneficiary(id, bob);
            vm.expectRevert(KirealLocks.NotBeneficiary.selector);
            locks.acceptBeneficiary(id);
        }
    }

    function test_aFailingTokenKeepsTheLock() public {
        FalseToken bad = new FalseToken();
        bad.mint(alice, 1000e18);
        vm.startPrank(alice);
        bad.approve(address(locks), 1000e18);
        locks.create(address(bad), _one(_schedule()));
        vm.stopPrank();
        vm.warp(NOW + 1000 hours);
        bad.setBroken(true);
        vm.expectRevert(abi.encodeWithSelector(SafeERC20.SafeERC20FailedOperation.selector, address(bad)));
        locks.release(1);
        assertEq(locks.getLock(1).released, 0);
        assertEq(locks.lockedOf(address(bad)), 1000e18);
        bad.setBroken(false);
        assertEq(locks.release(1), 1000e18);
        assertEq(bad.balanceOf(bob), 1000e18);
    }

    function test_oneTokensLossDoesNotTouchAnother() public {
        SeizableToken seized = new SeizableToken();
        seized.mint(alice, 1000e18);
        vm.startPrank(alice);
        seized.approve(address(locks), 1000e18);
        locks.create(address(seized), _one(_schedule()));
        vm.stopPrank();
        _create(_schedule());
        seized.seize(address(locks), 600e18);
        vm.warp(NOW + 1000 hours);
        vm.expectRevert(
            abi.encodeWithSelector(IERC20Errors.ERC20InsufficientBalance.selector, address(locks), 400e18, 1000e18)
        );
        locks.release(1);
        assertEq(locks.release(2), 1000e18);
        assertEq(token.balanceOf(bob), 1000e18);
    }

    function testFuzz_neverPaysMoreThanTheSchedule(
        uint256 amount,
        uint64 start,
        uint64 cliff,
        uint64 duration,
        uint64[8] memory jumps
    ) public {
        KirealLocks.Schedule memory s = _schedule();
        s.amount = bound(amount, 1, type(uint256).max - 1e30);
        s.duration = uint64(bound(duration, 1 hours, 3650 days));
        s.start = uint64(bound(start, NOW - 365 days, NOW + 3650 days));
        s.cliff = uint64(bound(cliff, s.start, s.start + s.duration));
        token.mint(alice, s.amount);
        _create(s);
        uint256 paid;
        uint256 last;
        for (uint256 i; i < jumps.length; ++i) {
            vm.warp(vm.getBlockTimestamp() + bound(jumps[i], 0, (3650 days + 365 days) / 4));
            uint256 vested = math.vested(s.amount, s.start, s.cliff, s.duration, uint64(vm.getBlockTimestamp()));
            assertEq(locks.vestedAt(1, uint64(vm.getBlockTimestamp())), vested);
            assertGe(vested, last);
            assertLe(vested, s.amount);
            last = vested;
            if (vested > paid) {
                assertEq(locks.releasable(1), vested - paid);
                paid += locks.release(1);
            }
            assertEq(paid, vested);
            assertEq(token.balanceOf(bob), paid);
            assertEq(token.balanceOf(address(locks)), s.amount - paid);
            assertEq(locks.lockedOf(address(token)), s.amount - paid);
        }
        vm.warp(uint256(s.start) + s.duration);
        if (paid < s.amount) locks.release(1);
        assertEq(token.balanceOf(bob), s.amount);
    }
}

/// @dev What the comment of KirealLocks says about tokens that it can't handle. Nobody can correct it once the contract
///      is deployed.
contract KirealLocksStrangeTokenTest is LocksBase {
    /// @dev Two of the usual locks for bob, 1,000 tokens each.
    function _lockTwice(PlainToken strange) private {
        strange.mint(alice, 1e24);
        vm.startPrank(alice);
        strange.approve(address(locks), type(uint256).max);
        locks.create(address(strange), _one(_schedule()));
        locks.create(address(strange), _one(_schedule()));
        vm.stopPrank();
    }

    function test_aLimitPerTransferStopsReleasesForGood() public {
        LimitedToken limited = new LimitedToken();
        _lockTwice(limited);
        limited.setLimit(100e18);
        vm.warp(NOW + 100 hours);
        assertEq(locks.release(1), 100e18);
        // The second lock waited one hour longer. From now on, its amount is above the limit and only grows.
        vm.warp(NOW + 101 hours);
        vm.expectRevert(LimitedToken.AboveLimit.selector);
        locks.release(2);
        vm.warp(NOW + 1000 hours);
        vm.expectRevert(LimitedToken.AboveLimit.selector);
        locks.release(2);
        assertEq(locks.releasable(2), 1000e18);
        assertEq(limited.balanceOf(bob), 100e18);
    }

    function test_aFeeOnTopIsNotNoticedAndTheLastReleaseFails() public {
        SurchargeToken surcharge = new SurchargeToken();
        _lockTwice(surcharge);
        assertEq(surcharge.balanceOf(address(locks)), 2000e18);
        vm.warp(NOW + 1000 hours);
        assertEq(locks.release(1), 1000e18);
        assertEq(surcharge.balanceOf(bob), 1000e18);
        // The fee came out of the second lock's tokens.
        assertEq(surcharge.balanceOf(address(locks)), 990e18);
        assertEq(locks.lockedOf(address(surcharge)), 1000e18);
        vm.expectRevert(
            abi.encodeWithSelector(IERC20Errors.ERC20InsufficientBalance.selector, address(locks), 990e18, 1000e18)
        );
        locks.release(2);
    }

    function test_noNewLockWhileSomethingIsMissing() public {
        SeizableToken seized = new SeizableToken();
        _lockTwice(seized);
        seized.seize(address(locks), 1);
        vm.startPrank(alice);
        vm.expectRevert(KirealLocks.UnsupportedToken.selector);
        locks.create(address(seized), _one(_schedule()));
        assertEq(locks.lockCount(), 2);
        assertEq(locks.lockedOf(address(seized)), 2000e18);
        // Anybody can give back what is missing.
        seized.transfer(address(locks), 1);
        assertEq(locks.create(address(seized), _one(_schedule())), 3);
        vm.stopPrank();
    }

    /// @dev A token's maker knows its address before it exists, and can have locks there that nobody has paid for.
    function test_aLockFromBeforeTheTokenWasRealTakesNothingFromOthers() public {
        address place = makeAddr("place");
        vm.etch(place, address(new YesToken()).code);
        locks.create(place, _one(_schedule()));
        vm.etch(place, address(new PlainToken("Real Token", "REAL", 18)).code);
        PlainToken real = PlainToken(place);
        assertEq(real.balanceOf(address(locks)), 0);
        assertEq(locks.lockedOf(place), 1000e18);

        real.mint(alice, 5000e18);
        vm.startPrank(alice);
        real.approve(address(locks), 5000e18);
        vm.expectRevert(KirealLocks.UnsupportedToken.selector);
        locks.create(place, _one(_schedule()));
        vm.stopPrank();
        assertEq(real.balanceOf(alice), 5000e18);
        vm.warp(NOW + 1000 hours);
        vm.expectRevert(
            abi.encodeWithSelector(IERC20Errors.ERC20InsufficientBalance.selector, address(locks), 0, 1000e18)
        );
        locks.release(1);
    }

    function test_aTransferThatMovesNothingIsNoRelease() public {
        SilentToken silent = new SilentToken();
        _lockTwice(silent);
        silent.setSilent(true);
        vm.warp(NOW + 1000 hours);
        bytes memory refusal = abi.encodeWithSelector(SafeERC20.SafeERC20FailedOperation.selector, address(silent));
        vm.expectRevert(refusal);
        locks.release(1);
        vm.expectRevert(refusal);
        locks.releaseMany(_ids(1, 2));
        assertEq(locks.getLock(1).released, 0);
        assertEq(locks.lockedOf(address(silent)), 2000e18);
        silent.setSilent(false);
        assertEq(locks.releaseMany(_ids(1, 2)), 2);
        assertEq(silent.balanceOf(bob), 2000e18);
    }

    function test_aTokenWithoutAnswersKeepsTheLock() public {
        _create(_schedule());
        bytes memory code = address(token).code;
        // Every call works and says nothing, like a proxy that has lost the code behind it.
        vm.etch(address(token), hex"00");
        vm.warp(NOW + 1000 hours);
        vm.expectRevert(bytes(""));
        locks.release(1);
        assertEq(locks.getLock(1).released, 0);
        vm.etch(address(token), code);
        assertEq(locks.release(1), 1000e18);
        assertEq(token.balanceOf(bob), 1000e18);
    }

    function test_aTokenThatRoundsCanStillLeave() public {
        ShareToken shares = new ShareToken();
        shares.mint(alice, 1000e18);
        vm.startPrank(alice);
        shares.approve(address(locks), 1000e18);
        locks.create(address(shares), _one(_schedule()));
        vm.stopPrank();
        shares.setWorth(1.5e18);
        vm.warp(NOW + 1000 hours);
        assertEq(locks.release(1), 1000e18);
        assertEq(shares.balanceOf(address(locks)), 500e18 + 1);
        assertEq(shares.balanceOf(bob), 1000e18 - 1);
    }

    function test_aFeeThatStartsLaterIsPaidByTheBeneficiary() public {
        LateFeeToken late = new LateFeeToken();
        _lockTwice(late);
        late.startCharging();
        vm.warp(NOW + 1000 hours);
        vm.expectEmit(address(locks));
        emit KirealLocks.LockReleased(1, bob, 1000e18);
        assertEq(locks.release(1), 1000e18);
        assertEq(late.balanceOf(bob), 990e18);
        // The other lock still gets everything that the contract owes it.
        assertEq(late.balanceOf(address(locks)), locks.lockedOf(address(late)));
    }

    function test_anNftWithTheIdOneNeverLeaves() public {
        TestNft nft = new TestNft();
        nft.mint(alice, 1);
        nft.mint(alice, 2);
        KirealLocks.Schedule memory s = _schedule();
        vm.startPrank(alice);
        nft.setApprovalForAll(address(locks), true);
        s.amount = 2;
        vm.expectRevert(KirealLocks.UnsupportedToken.selector);
        locks.create(address(nft), _one(s));
        s.amount = 1;
        locks.create(address(nft), _one(s));
        vm.stopPrank();
        assertEq(nft.ownerOf(1), address(locks));
        assertEq(nft.ownerOf(2), alice);

        vm.warp(NOW + 5000 hours);
        assertEq(locks.releasable(1), 1);
        // The NFT has no such function, so it gives no reason.
        vm.expectRevert(bytes(""));
        locks.release(1);
        assertEq(nft.ownerOf(1), address(locks));
    }
}

contract KirealLocksBeneficiaryTest is LocksBase {
    function test_changesHandsInTwoSteps() public {
        _create(_schedule());
        vm.expectEmit(address(locks));
        emit KirealLocks.BeneficiaryTransferStarted(1, bob, carol);
        vm.prank(bob);
        locks.transferBeneficiary(1, carol);
        assertEq(locks.pendingBeneficiary(1), carol);
        assertEq(locks.getLock(1).beneficiary, bob);

        // Until it is accepted, releases still go to the old address.
        vm.warp(NOW + 100 hours);
        locks.release(1);
        assertEq(token.balanceOf(bob), 100e18);

        vm.prank(stranger);
        vm.expectRevert(KirealLocks.NotBeneficiary.selector);
        locks.acceptBeneficiary(1);
        vm.expectEmit(address(locks));
        emit KirealLocks.BeneficiaryTransferred(1, bob, carol);
        vm.prank(carol);
        locks.acceptBeneficiary(1);
        assertEq(locks.pendingBeneficiary(1), address(0));
        assertEq(locks.getLock(1).beneficiary, carol);

        vm.warp(NOW + 200 hours);
        locks.release(1);
        assertEq(token.balanceOf(bob), 100e18);
        assertEq(token.balanceOf(carol), 100e18);

        // The old beneficiary has no say any more, and nobody can accept twice.
        vm.prank(bob);
        vm.expectRevert(KirealLocks.NotBeneficiary.selector);
        locks.transferBeneficiary(1, bob);
        vm.prank(carol);
        vm.expectRevert(KirealLocks.NotBeneficiary.selector);
        locks.acceptBeneficiary(1);
    }

    function test_anOfferCanBeReplacedOrWithdrawn() public {
        _create(_schedule());
        vm.startPrank(bob);
        locks.transferBeneficiary(1, carol);
        locks.transferBeneficiary(1, stranger);
        vm.stopPrank();
        vm.prank(carol);
        vm.expectRevert(KirealLocks.NotBeneficiary.selector);
        locks.acceptBeneficiary(1);
        vm.prank(bob);
        locks.transferBeneficiary(1, address(0));
        vm.prank(stranger);
        vm.expectRevert(KirealLocks.NotBeneficiary.selector);
        locks.acceptBeneficiary(1);
        assertEq(locks.getLock(1).beneficiary, bob);
    }

    function test_onlyTheBeneficiaryCanOffer() public {
        _create(_schedule());
        // Whoever made the lock has no power over it.
        vm.prank(alice);
        vm.expectRevert(KirealLocks.NotBeneficiary.selector);
        locks.transferBeneficiary(1, alice);
        KirealLocks.Schedule memory fixedLock = _schedule();
        fixedLock.transferable = false;
        _create(fixedLock);
        vm.prank(bob);
        vm.expectRevert(KirealLocks.NotTransferable.selector);
        locks.transferBeneficiary(2, carol);
    }
}

/// @dev Tries to use every entry point again from inside a token's callback.
contract Reentrant is ITokenHooks {
    KirealLocks private immutable _locks;
    CallbackToken private immutable _token;
    uint256 public refused;
    bool private _armed;

    constructor(KirealLocks locks_, CallbackToken token_) {
        (_locks, _token) = (locks_, token_);
        token_.setCalls(true);
        token_.approve(address(locks_), type(uint256).max);
    }

    function arm() external {
        _armed = true;
    }

    function create(KirealLocks.Schedule[] memory list) external returns (uint256) {
        return _locks.create(address(_token), list);
    }

    function beforeSend(address, address, uint256) external {
        _attack();
    }

    function afterReceive(address, address, uint256) external {
        _attack();
    }

    function _attack() private {
        if (!_armed) return;
        uint256[] memory ids = new uint256[](1);
        ids[0] = 1;
        KirealLocks.Schedule[] memory list = new KirealLocks.Schedule[](1);
        list[0] =
            KirealLocks.Schedule(address(this), 1, uint64(block.timestamp), uint64(block.timestamp), 1 hours, true);
        bytes[3] memory calls = [
            abi.encodeCall(_locks.release, (1)),
            abi.encodeCall(_locks.releaseMany, (ids)),
            abi.encodeCall(_locks.create, (address(_token), list))
        ];
        for (uint256 i; i < calls.length; ++i) {
            (bool ok, bytes memory answer) = address(_locks).call(calls[i]);
            require(!ok, "reentered");
            require(bytes4(answer) == ReentrancyGuard.ReentrancyGuardReentrantCall.selector, "another reason");
            ++refused;
        }
    }
}

contract KirealLocksReentrancyTest is LocksBase {
    CallbackToken private callback;
    Reentrant private attacker;

    function setUp() public override {
        super.setUp();
        callback = new CallbackToken();
        attacker = new Reentrant(locks, callback);
        callback.mint(address(attacker), 1000e18);
        // Someone else's tokens, which an attacker would like to reach.
        callback.mint(alice, 5000e18);
        vm.startPrank(alice);
        callback.approve(address(locks), type(uint256).max);
        KirealLocks.Schedule memory s = _schedule();
        s.beneficiary = address(attacker);
        locks.create(address(callback), _one(s));
        s.beneficiary = bob;
        s.amount = 4000e18;
        locks.create(address(callback), _one(s));
        vm.stopPrank();
    }

    function test_releaseCannotBeReentered() public {
        vm.warp(NOW + 500 hours);
        attacker.arm();
        assertEq(locks.release(1), 500e18);
        assertEq(attacker.refused(), 3);
        assertEq(callback.balanceOf(address(attacker)), 1500e18);
        assertEq(callback.balanceOf(address(locks)), 4500e18);
        assertEq(locks.lockedOf(address(callback)), 4500e18);
    }

    function test_createCannotBeReentered() public {
        vm.warp(NOW + 500 hours);
        attacker.arm();
        KirealLocks.Schedule memory s = _schedule();
        assertEq(attacker.create(_one(s)), 3);
        assertEq(attacker.refused(), 3);
        assertEq(locks.lockCount(), 3);
        assertEq(callback.balanceOf(address(locks)), 6000e18);
        assertEq(locks.lockedOf(address(callback)), 6000e18);
    }
}
