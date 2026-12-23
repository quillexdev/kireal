// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @title KirealReports
/// @notice Records who sent the hash of a report first, and when. That proves that somebody knew the hash at that time.
///         It doesn't prove who made the report, or that it's right. Anyone can check that by recomputing the report.
contract KirealReports {
    struct Anchor {
        address by;
        uint64 at;
    }

    uint256 public constant VERSION = 1;

    /// @notice Who recorded a hash first, and when. Nobody can replace it.
    mapping(bytes32 reportHash => Anchor) public firstAnchor;
    mapping(bytes32 reportHash => mapping(address by => bool)) public hasAnchored;

    event ReportAnchored(
        bytes32 indexed reportHash, address indexed token, address indexed by, uint64 l2Block, bool first
    );

    error InvalidReport();
    error AlreadyAnchored();

    /// @notice Records `reportHash`. `token` and `l2Block` are the caller's hints and aren't checked here.
    function anchor(bytes32 reportHash, address token, uint64 l2Block) external {
        if (reportHash == bytes32(0) || token == address(0)) revert InvalidReport();
        if (hasAnchored[reportHash][msg.sender]) revert AlreadyAnchored();
        hasAnchored[reportHash][msg.sender] = true;
        // No block has the time zero, so zero means that nobody anchored this hash yet.
        // slither-disable-next-line incorrect-equality
        bool first = firstAnchor[reportHash].at == 0;
        // 64 bits hold every second for longer than the universe has existed.
        // forge-lint: disable-next-line(unsafe-typecast)
        if (first) firstAnchor[reportHash] = Anchor(msg.sender, uint64(block.timestamp));
        emit ReportAnchored(reportHash, token, msg.sender, l2Block, first);
    }
}
