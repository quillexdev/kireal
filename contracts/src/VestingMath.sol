// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";

/// @title VestingMath
/// @dev Shared by KirealMath and KirealLocks, so that the site and the locks can't disagree.
library VestingMath {
    /// @notice How much of `total` has vested at `timestamp`: nothing before the cliff, then linear since `start`.
    function vested(uint256 total, uint64 start, uint64 cliff, uint64 duration, uint64 timestamp)
        internal
        pure
        returns (uint256)
    {
        if (timestamp < cliff || timestamp < start) return 0;
        uint256 elapsed = uint256(timestamp) - start;
        if (elapsed >= duration) return total;
        return FullMath.mulDiv(total, elapsed, duration);
    }
}
