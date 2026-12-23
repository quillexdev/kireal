// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {Test} from "forge-std/Test.sol";
import {KirealLocks} from "../src/KirealLocks.sol";
import {PlainToken} from "./infra/TestTokens.sol";
import {SeizableToken} from "./mocks/HostileTokens.sol";

/// @dev Makes and releases locks of two tokens. The balance of one of them also changes while nobody calls the locks. Every
///      call says beforehand what has to happen.
contract ShortfallHandler is Test {
    KirealLocks public immutable locks;
    SeizableToken public immutable changing = new SeizableToken();
    PlainToken public immutable steady = new PlainToken("Steady Token", "STEADY", 18);

    constructor(KirealLocks locks_) {
        locks = locks_;
        steady.approve(address(locks_), type(uint256).max);
        changing.approve(address(locks_), type(uint256).max);
    }

    function create(uint256 beneficiary, bool isSteady, uint256 amount, uint256 duration) external {
        PlainToken token = isSteady ? steady : changing;
        KirealLocks.Schedule[] memory list = new KirealLocks.Schedule[](1);
        uint64 start = uint64(vm.getBlockTimestamp());
        list[0] = KirealLocks.Schedule({
            beneficiary: vm.addr(bound(beneficiary, 1, 4)),
            amount: bound(amount, 1, 1e24),
            start: start,
            cliff: start,
            duration: uint64(bound(duration, 1 hours, 200 days)),
            transferable: false
        });
        token.mint(address(this), list[0].amount);
        bool isShort = token.balanceOf(address(locks)) < locks.lockedOf(address(token));
        if (isShort) vm.expectRevert(KirealLocks.UnsupportedToken.selector);
        locks.create(address(token), list);
        if (isShort) return;
        assertGe(token.balanceOf(address(locks)), locks.lockedOf(address(token)), "a new lock isn't covered");
    }

    function release(uint256 id) external {
        if (locks.lockCount() == 0) return;
        id = bound(id, 1, locks.lockCount());
        KirealLocks.Lock memory l = locks.getLock(id);
        PlainToken token = PlainToken(l.token);
        uint256 due = locks.releasable(id);
        uint256 has = token.balanceOf(address(locks));
        uint256 held = token.balanceOf(l.beneficiary);
        bool works = due > 0 && due <= has;
        if (due == 0) {
            vm.expectRevert(KirealLocks.NothingToRelease.selector);
        } else if (!works) {
            vm.expectRevert(
                abi.encodeWithSelector(IERC20Errors.ERC20InsufficientBalance.selector, address(locks), has, due)
            );
        }
        locks.release(id);
        assertEq(token.balanceOf(l.beneficiary), works ? held + due : held);
    }

    function takeAway(uint256 amount) external {
        changing.seize(address(locks), bound(amount, 0, changing.balanceOf(address(locks))));
    }

    /// @dev Often exactly what is missing.
    function giveBack(uint256 amount) external {
        uint256 owed = locks.lockedOf(address(changing));
        uint256 has = changing.balanceOf(address(locks));
        uint256 missing = owed > has ? owed - has : 0;
        changing.mint(address(locks), amount % 2 == 0 ? missing : bound(amount, 0, missing));
    }

    function wait_(uint256 time) external {
        vm.warp(vm.getBlockTimestamp() + bound(time, 0, 45 days));
    }
}

/// forge-config: default.invariant.runs = 128
/// forge-config: default.invariant.fail-on-revert = true
contract LocksShortfallTest is Test {
    KirealLocks private locks;
    ShortfallHandler private handler;

    function setUp() public {
        vm.warp(1_800_000_000);
        locks = new KirealLocks();
        handler = new ShortfallHandler(locks);
        targetContract(address(handler));
    }

    /// @dev Whatever happens to one token never touches the locks of another one.
    function invariant_theOtherTokenIsAlwaysThere() public view {
        PlainToken steady = handler.steady();
        assertEq(steady.balanceOf(address(locks)), locks.lockedOf(address(steady)));
    }

    /// @dev As soon as somebody gives back what is missing, every lock pays everything.
    function afterInvariant() public {
        PlainToken changing = handler.changing();
        uint256 owed = locks.lockedOf(address(changing));
        uint256 has = changing.balanceOf(address(locks));
        if (has < owed) changing.mint(address(locks), owed - has);
        vm.warp(vm.getBlockTimestamp() + 10_000 days);
        for (uint256 id = 1; id <= locks.lockCount(); ++id) {
            if (locks.releasable(id) > 0) locks.release(id);
            KirealLocks.Lock memory l = locks.getLock(id);
            assertEq(l.released, l.total);
        }
        assertEq(locks.lockedOf(address(changing)), 0);
        assertEq(handler.steady().balanceOf(address(locks)), 0);
    }
}
