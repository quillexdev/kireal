// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {VestingMath} from "./VestingMath.sol";

/// @title KirealLocks
/// @notice Holds tokens and releases them on a schedule that nobody can change, including whoever made the lock.
///         There is no owner, no fee and no emergency withdrawal.
///
///         For ERC-20 tokens only. An NFT with the ID 1 would be taken as an amount of 1, and it could never leave,
///         because ERC-721 doesn't have the function that releases need.
///
///         A token is refused unless exactly the full amount arrives when the lock is made. A fee on top of the amount,
///         or one that starts later, isn't noticed. With a fee on top, every release takes more out of this contract
///         than the lock says, so the last releases of that token can fail. With a fee that starts later, the
///         beneficiary gets less than the lock says.
///
///         A release always pays everything that has vested and can't be split. A token that limits how much may move
///         at once, or how much an address may hold, can keep it from paying, and waiting only makes the amount larger.
///         All locks of a token are paid from this one address. If a token lets an address send only once in a while,
///         anybody with a tiny lock can keep the others waiting.
///
///         Tokens that change balances by themselves aren't supported: if this contract's balance shrinks, the last
///         releases of that token can fail. Until somebody gives back what is missing, no new lock of that token can be
///         made, because it would pay the older ones. A token that can freeze addresses can also stop releases, and so
///         does one whose own code stops working, such as a Stylus program that nobody renews. Other tokens' locks are
///         never affected.
///
///         Whoever makes a token can also record locks of it that nobody has paid for, for example before the token has
///         its final code. Then this contract has less than `lockedOf` says, as if something had been taken away.
contract KirealLocks is ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Lock {
        address token;
        uint64 start;
        address beneficiary;
        uint64 cliff;
        address creator;
        uint64 duration;
        bool transferable;
        uint256 total;
        uint256 released;
    }

    struct Schedule {
        address beneficiary;
        uint256 amount;
        uint64 start;
        uint64 cliff;
        uint64 duration;
        bool transferable;
    }

    uint256 public constant VERSION = 1;
    uint256 public constant MAX_BATCH = 100;
    uint64 public constant MIN_DURATION = 1 hours;
    uint64 public constant MAX_DURATION = 3650 days;
    uint64 public constant MAX_PAST_START = 365 days;

    /// @notice The ID of the newest lock. IDs start at 1.
    uint256 public lockCount;
    /// @notice Tokens that this contract still owes to beneficiaries. What has vested counts until it's released, so this
    ///         isn't what is still locked.
    mapping(address token => uint256) public lockedOf;
    /// @notice The address that may accept a lock, or zero.
    mapping(uint256 lockId => address) public pendingBeneficiary;
    mapping(uint256 lockId => Lock) private _locks;

    event LockCreated(
        uint256 indexed lockId,
        address indexed token,
        address indexed beneficiary,
        address creator,
        uint256 total,
        uint64 start,
        uint64 cliff,
        uint64 duration,
        bool transferable
    );
    event LockReleased(uint256 indexed lockId, address indexed beneficiary, uint256 amount);
    event BeneficiaryTransferStarted(uint256 indexed lockId, address indexed from, address indexed to);
    event BeneficiaryTransferred(uint256 indexed lockId, address indexed from, address indexed to);

    error InvalidSchedule(uint256 index);
    error InvalidBatch();
    error UnsupportedToken();
    error UnknownLock();
    error NothingToRelease();
    error NotTransferable();
    error NotBeneficiary();

    /// @notice Locks `token` under one or more schedules. The caller must approve the sum first.
    function create(address token, Schedule[] calldata schedules) external nonReentrant returns (uint256 firstLockId) {
        uint256 n = schedules.length;
        if (n == 0 || n > MAX_BATCH) revert InvalidBatch();
        if (token.code.length == 0) revert UnsupportedToken();

        firstLockId = lockCount + 1;
        uint256 sum = 0;
        for (uint256 i; i < n; ++i) {
            _checkSchedule(schedules[i], i);
            sum += schedules[i].amount;
            _add(firstLockId + i, token, schedules[i]);
        }
        lockCount = firstLockId + n - 1;
        uint256 owed = lockedOf[token];
        lockedOf[token] = owed + sum;

        uint256 before = IERC20(token).balanceOf(address(this));
        // Something is missing already, and these tokens would pay the older locks.
        if (before < owed) revert UnsupportedToken();
        IERC20(token).safeTransferFrom(msg.sender, address(this), sum);
        // The exact sum has to arrive. Otherwise some lock could only be paid with another lock's tokens.
        // forge-lint: disable-next-line(incorrect-strict-equality)
        if (IERC20(token).balanceOf(address(this)) != before + sum) revert UnsupportedToken();
    }

    /// @notice Sends everything that has vested to the beneficiary. Anyone may call this.
    function release(uint256 lockId) external nonReentrant returns (uint256 amount) {
        amount = _release(lockId);
        // Zero means that nothing is due yet. It isn't a balance that someone else could shift.
        // slither-disable-next-line incorrect-equality
        if (amount == 0) revert NothingToRelease();
    }

    /// @notice Releases several locks and skips those with nothing to release.
    function releaseMany(uint256[] calldata lockIds) external nonReentrant returns (uint256 releasedCount) {
        if (lockIds.length == 0 || lockIds.length > MAX_BATCH) revert InvalidBatch();
        for (uint256 i; i < lockIds.length; ++i) {
            if (_release(lockIds[i]) != 0) ++releasedCount;
        }
        if (releasedCount == 0) revert NothingToRelease();
    }

    /// @notice Offers the lock to `to`. Nothing changes until that address accepts. Zero withdraws the offer.
    function transferBeneficiary(uint256 lockId, address to) external {
        Lock storage l = _existing(lockId);
        if (msg.sender != l.beneficiary) revert NotBeneficiary();
        if (!l.transferable) revert NotTransferable();
        pendingBeneficiary[lockId] = to;
        emit BeneficiaryTransferStarted(lockId, msg.sender, to);
    }

    /// @notice Takes over a lock that was offered to the caller.
    function acceptBeneficiary(uint256 lockId) external {
        if (msg.sender != pendingBeneficiary[lockId]) revert NotBeneficiary();
        Lock storage l = _existing(lockId);
        address from = l.beneficiary;
        l.beneficiary = msg.sender;
        // The event below reports this change too.
        // forge-lint: disable-next-line(missing-events-access-control)
        delete pendingBeneficiary[lockId];
        emit BeneficiaryTransferred(lockId, from, msg.sender);
    }

    function getLock(uint256 lockId) external view returns (Lock memory) {
        return _existing(lockId);
    }

    /// @notice How much of the lock has vested at `timestamp`, including what was already released.
    function vestedAt(uint256 lockId, uint64 timestamp) public view returns (uint256) {
        Lock storage l = _existing(lockId);
        return VestingMath.vested(l.total, l.start, l.cliff, l.duration, timestamp);
    }

    /// @notice How much `release` would send now.
    function releasable(uint256 lockId) external view returns (uint256) {
        return vestedAt(lockId, _now()) - _locks[lockId].released;
    }

    function _add(uint256 lockId, address token, Schedule calldata s) private {
        _locks[lockId] = Lock({
            token: token,
            start: s.start,
            beneficiary: s.beneficiary,
            cliff: s.cliff,
            creator: msg.sender,
            duration: s.duration,
            transferable: s.transferable,
            total: s.amount,
            released: 0
        });
        emit LockCreated(
            lockId, token, s.beneficiary, msg.sender, s.amount, s.start, s.cliff, s.duration, s.transferable
        );
    }

    /// @dev The only place where tokens leave this contract. One token that fails makes a whole batch fail.
    // forge-lint: disable-next-item(calls-loop, require-revert-in-loop)
    function _release(uint256 lockId) private returns (uint256 amount) {
        Lock storage l = _existing(lockId);
        amount = vestedAt(lockId, _now()) - l.released;
        if (amount > 0) {
            IERC20 token = IERC20(l.token);
            uint256 before = token.balanceOf(address(this));
            l.released += amount;
            lockedOf[l.token] -= amount;
            emit LockReleased(lockId, l.beneficiary, amount);
            token.safeTransfer(l.beneficiary, amount);
            // Some tokens answer a transfer without making it. Then nothing was paid, and the lock has to stay as it is.
            // The amount isn't compared, because a token that counts in shares can move one unit less.
            if (token.balanceOf(address(this)) >= before) {
                revert SafeERC20.SafeERC20FailedOperation(address(token));
            }
        }
    }

    /// @dev One unknown lock makes a whole batch fail.
    // forge-lint: disable-next-item(require-revert-in-loop)
    function _existing(uint256 lockId) private view returns (Lock storage l) {
        l = _locks[lockId];
        if (l.token == address(0)) revert UnknownLock();
    }

    /// @dev One wrong schedule makes a whole batch fail. The chain's sequencer gives each block its time, and could set
    ///      it up to an hour ahead or a day back. That matters for a lock of hours, but not for one of months.
    // forge-lint: disable-next-item(block-timestamp, require-revert-in-loop)
    function _checkSchedule(Schedule calldata s, uint256 index) private view {
        if (
            s.beneficiary == address(0) || s.beneficiary == address(this) || s.amount == 0 || s.duration < MIN_DURATION
                || s.duration > MAX_DURATION || uint256(s.start) + MAX_PAST_START < block.timestamp
                || s.start > block.timestamp + MAX_DURATION || s.cliff < s.start
                || s.cliff > uint256(s.start) + s.duration
        ) revert InvalidSchedule(index);
    }

    /// @dev 64 bits hold every second for longer than the universe has existed.
    function _now() private view returns (uint64) {
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint64(block.timestamp);
    }
}
