// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Test} from "forge-std/Test.sol";
import {KirealLocks} from "../src/KirealLocks.sol";
import {FeeToken, NoReturnToken, PlainToken} from "./infra/TestTokens.sol";
import {CallbackToken, ITokenHooks} from "./mocks/HostileTokens.sol";

interface IToken {
    function balanceOf(address account) external view returns (uint256);
    function approve(address spender, uint256 amount) external;
    function mint(address to, uint256 amount) external;
}

/// @dev An account that answers token callbacks with an attack on the locks. The handler arms it while a call to the locks
///      is running, because every attack has to fail then.
contract Attacker is ITokenHooks {
    KirealLocks private immutable _locks;
    bool private _armed;
    uint256 public attacks;

    constructor(KirealLocks locks_, CallbackToken token) {
        _locks = locks_;
        token.setCalls(true);
    }

    function arm(bool armed) external {
        _armed = armed;
    }

    function beforeSend(address, address, uint256) external {
        _attack();
    }

    function afterReceive(address, address, uint256) external {
        _attack();
    }

    function _attack() private {
        if (!_armed) return;
        uint256 newest = _locks.lockCount();
        for (uint256 id = newest; id > 0 && id + 3 > newest; --id) {
            (bool ok, bytes memory answer) = address(_locks).call(abi.encodeCall(_locks.release, (id)));
            require(!ok && bytes4(answer) == ReentrancyGuard.ReentrancyGuardReentrantCall.selector, "reentered");
            ++attacks;
        }
    }
}

/// @dev Performs random but meaningful actions and keeps its own books, which the invariants compare with the contract.
contract LocksHandler is Test {
    KirealLocks public immutable locks;
    Attacker public immutable attacker;
    IToken[] public tokens;
    address[] public actors;

    mapping(address token => uint256) public deposited;
    mapping(address token => uint256) public paidOut;
    mapping(uint256 lockId => uint256) public highestVested;
    mapping(string => uint256) public calls;

    /// @dev Makes the parts below differ, even if they get the same random numbers.
    uint256 private immutable _part;

    constructor(KirealLocks locks_, uint256 part) {
        (locks, _part) = (locks_, part);
        CallbackToken callback = new CallbackToken();
        tokens.push(IToken(address(new PlainToken("Token", "TKN", 18))));
        tokens.push(IToken(address(callback)));
        tokens.push(IToken(address(new NoReturnToken())));
        tokens.push(IToken(address(new FeeToken())));
        for (uint256 i; i < 4; ++i) {
            actors.push(makeAddr(string.concat("actor", vm.toString(i))));
        }
        attacker = new Attacker(locks_, callback);
        actors.push(address(attacker));
    }

    modifier underAttack() {
        attacker.arm(true);
        _;
        attacker.arm(false);
    }

    function tokenCount() external view returns (uint256) {
        return tokens.length;
    }

    function actorCount() external view returns (uint256) {
        return actors.length;
    }

    function create(uint256 seed, uint256 tokenSeed, uint256 actorSeed, uint256 size) external {
        IToken token = tokens[tokenSeed % tokens.length];
        address creator = actors[actorSeed % actors.length];
        KirealLocks.Schedule[] memory list = new KirealLocks.Schedule[](bound(size, 1, 3));
        uint256 sum;
        for (uint256 i; i < list.length; ++i) {
            uint256 r = uint256(keccak256(abi.encode(seed, _part, i)));
            uint64 duration = uint64(bound(r, 1 hours, 400 days));
            uint64 start = uint64(bound(r >> 32, block.timestamp - 365 days, block.timestamp + 60 days));
            list[i] = KirealLocks.Schedule({
                beneficiary: actors[(r >> 64) % actors.length],
                amount: bound(r >> 96, 1, r % 5 == 0 ? 10 : 1e30),
                start: start,
                cliff: uint64(bound(r >> 160, start, start + duration)),
                duration: duration,
                transferable: r % 3 != 0
            });
            sum += list[i].amount;
        }
        token.mint(creator, sum);
        vm.startPrank(creator);
        token.approve(address(locks), sum);
        uint256 before = token.balanceOf(address(locks));
        attacker.arm(true);
        try locks.create(address(token), list) {
            assertEq(token.balanceOf(address(locks)), before + sum);
            deposited[address(token)] += sum;
            ++calls["create"];
        } catch (bytes memory reason) {
            // Only the token with a fee may be refused, and only once the fee isn't zero.
            assertEq(address(token), address(tokens[3]));
            assertEq(bytes4(reason), KirealLocks.UnsupportedToken.selector);
            assertEq(token.balanceOf(address(locks)), before);
            ++calls["create refused"];
        }
        attacker.arm(false);
        vm.stopPrank();
    }

    function release(uint256 idSeed, uint256 actorSeed) external underAttack {
        if (locks.lockCount() == 0) return;
        uint256 id = bound(idSeed, 1, locks.lockCount());
        KirealLocks.Lock memory l = locks.getLock(id);
        uint256 expected = locks.releasable(id);
        uint256 held = IToken(l.token).balanceOf(l.beneficiary);
        vm.prank(actors[actorSeed % actors.length]);
        try locks.release(id) returns (uint256 amount) {
            assertEq(amount, expected);
            assertGt(amount, 0);
            _paid(l, held, amount);
            ++calls["release"];
        } catch (bytes memory reason) {
            assertEq(expected, 0);
            assertEq(bytes4(reason), KirealLocks.NothingToRelease.selector);
            ++calls["release refused"];
        }
    }

    function releaseMany(uint256 idSeed, uint256 count) external underAttack {
        if (locks.lockCount() == 0) return;
        uint256[] memory ids = new uint256[](bound(count, 1, 8));
        for (uint256 i; i < ids.length; ++i) {
            ids[i] = bound(uint256(keccak256(abi.encode(idSeed, i))), 1, locks.lockCount());
        }
        uint256[][] memory expected = _balances();
        uint256 paying = _addWhatIsDue(ids, expected);
        try locks.releaseMany(ids) returns (uint256 released) {
            assertEq(released, paying);
            assertGt(released, 0);
            ++calls["releaseMany"];
        } catch (bytes memory reason) {
            assertEq(paying, 0);
            assertEq(bytes4(reason), KirealLocks.NothingToRelease.selector);
            ++calls["releaseMany refused"];
        }
        uint256[][] memory held = _balances();
        for (uint256 t; t < held.length; ++t) {
            assertEq(held[t], expected[t], "I6: somebody got something else");
        }
    }

    /// @dev What every actor holds of every token.
    function _balances() private view returns (uint256[][] memory held) {
        held = new uint256[][](tokens.length);
        for (uint256 t; t < held.length; ++t) {
            held[t] = new uint256[](actors.length);
            for (uint256 a; a < actors.length; ++a) {
                held[t][a] = tokens[t].balanceOf(actors[a]);
            }
        }
    }

    /// @dev Adds what each lock owes its beneficiary now, once for a lock that is named twice, and counts those locks.
    function _addWhatIsDue(uint256[] memory ids, uint256[][] memory held) private returns (uint256 paying) {
        for (uint256 i; i < ids.length; ++i) {
            bool repeated;
            for (uint256 j; j < i; ++j) {
                if (ids[j] == ids[i]) repeated = true;
            }
            uint256 due = locks.releasable(ids[i]);
            if (repeated || due == 0) continue;
            ++paying;
            KirealLocks.Lock memory l = locks.getLock(ids[i]);
            paidOut[l.token] += due;
            for (uint256 t; t < tokens.length; ++t) {
                for (uint256 a; a < actors.length; ++a) {
                    if (address(tokens[t]) == l.token && actors[a] == l.beneficiary) held[t][a] += due;
                }
            }
        }
    }

    function offer(uint256 idSeed, uint256 toSeed) external {
        if (locks.lockCount() == 0) return;
        uint256 id = bound(idSeed, 1, locks.lockCount());
        KirealLocks.Lock memory l = locks.getLock(id);
        address to = actors[toSeed % actors.length];
        vm.prank(l.beneficiary);
        if (!l.transferable) vm.expectRevert(KirealLocks.NotTransferable.selector);
        locks.transferBeneficiary(id, to);
        ++calls["offer"];
    }

    function accept(uint256 idSeed, uint256 actorSeed) external {
        if (locks.lockCount() == 0) return;
        uint256 id = bound(idSeed, 1, locks.lockCount());
        address pending = locks.pendingBeneficiary(id);
        address caller = actorSeed % 3 == 0 || pending == address(0) ? actors[actorSeed % actors.length] : pending;
        vm.prank(caller);
        if (caller != pending) vm.expectRevert(KirealLocks.NotBeneficiary.selector);
        locks.acceptBeneficiary(id);
        if (caller == pending) {
            assertEq(locks.getLock(id).beneficiary, caller);
            ++calls["accept"];
        }
    }

    function wait_(uint256 time) external {
        vm.warp(vm.getBlockTimestamp() + bound(time, 0, 45 days));
        for (uint256 id = 1; id <= locks.lockCount(); ++id) {
            uint256 vested = locks.vestedAt(id, uint64(vm.getBlockTimestamp()));
            assertGe(vested, highestVested[id], "I4: vested tokens went down");
            highestVested[id] = vested;
        }
    }

    function _paid(KirealLocks.Lock memory l, uint256 held, uint256 amount) private {
        assertEq(IToken(l.token).balanceOf(l.beneficiary), held + amount, "I6: the beneficiary got something else");
        paidOut[l.token] += amount;
    }
}

/// @dev The handler checks I4 and a part of I6 by itself, so none of its calls may fail. Four parts run at the same time.
abstract contract LocksInvariants is Test {
    KirealLocks private locks;
    LocksHandler private handler;

    function _part() internal pure virtual returns (uint256);

    function setUp() public {
        vm.warp(1_800_000_000);
        locks = new KirealLocks();
        handler = new LocksHandler(locks, _part());
        targetContract(address(handler));
        bytes4[] memory selectors = new bytes4[](8);
        selectors[0] = LocksHandler.create.selector;
        selectors[1] = LocksHandler.wait_.selector;
        selectors[2] = LocksHandler.release.selector;
        selectors[3] = LocksHandler.release.selector;
        selectors[4] = LocksHandler.releaseMany.selector;
        selectors[5] = LocksHandler.offer.selector;
        selectors[6] = LocksHandler.accept.selector;
        selectors[7] = LocksHandler.wait_.selector;
        targetSelector(FuzzSelector(address(handler), selectors));
    }

    /// @dev I1, I2, I3 and the part of I6 that every call shares, for all tokens and locks.
    function invariant_theBooksBalance() public view {
        uint256 count = locks.lockCount();
        uint256[] memory owed = new uint256[](handler.tokenCount());
        for (uint256 id = 1; id <= count; ++id) {
            KirealLocks.Lock memory l = locks.getLock(id);
            uint256 vested = locks.vestedAt(id, uint64(vm.getBlockTimestamp()));
            assertLe(l.released, vested, "I3: released more than has vested");
            assertLe(vested, l.total, "I3: vested more than the total");
            for (uint256 t; t < owed.length; ++t) {
                if (address(handler.tokens(t)) == l.token) owed[t] += l.total - l.released;
            }
        }
        for (uint256 t; t < owed.length; ++t) {
            IToken token = handler.tokens(t);
            uint256 balance = token.balanceOf(address(locks));
            assertGe(balance, locks.lockedOf(address(token)), "I1: the contract holds less than it owes");
            assertEq(locks.lockedOf(address(token)), owed[t], "I2: lockedOf isn't the sum of the locks");
            assertEq(
                balance,
                handler.deposited(address(token)) - handler.paidOut(address(token)),
                "I6: tokens left another way"
            );
        }
    }

    /// @dev I5, and that every token ends up with a beneficiary.
    function afterInvariant() public {
        vm.warp(vm.getBlockTimestamp() + 10_000 days);
        uint256 count = locks.lockCount();
        for (uint256 id = 1; id <= count; ++id) {
            if (locks.releasable(id) > 0) locks.release(id);
            KirealLocks.Lock memory l = locks.getLock(id);
            assertEq(l.released, l.total, "I5: a finished lock didn't pay everything");
        }
        for (uint256 t; t < handler.tokenCount(); ++t) {
            assertEq(locks.lockedOf(address(handler.tokens(t))), 0);
            assertEq(handler.tokens(t).balanceOf(address(locks)), 0);
        }
    }
}

/// forge-config: default.invariant.runs = 128
/// forge-config: default.invariant.fail-on-revert = true
contract LocksInvariantPart1Test is LocksInvariants {
    function _part() internal pure override returns (uint256) {
        return 1;
    }
}

/// forge-config: default.invariant.runs = 128
/// forge-config: default.invariant.fail-on-revert = true
contract LocksInvariantPart2Test is LocksInvariants {
    function _part() internal pure override returns (uint256) {
        return 2;
    }
}

/// forge-config: default.invariant.runs = 128
/// forge-config: default.invariant.fail-on-revert = true
contract LocksInvariantPart3Test is LocksInvariants {
    function _part() internal pure override returns (uint256) {
        return 3;
    }
}

/// forge-config: default.invariant.runs = 128
/// forge-config: default.invariant.fail-on-revert = true
contract LocksInvariantPart4Test is LocksInvariants {
    function _part() internal pure override returns (uint256) {
        return 4;
    }
}
