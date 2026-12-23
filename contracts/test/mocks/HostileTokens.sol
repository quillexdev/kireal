// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {PlainToken} from "../infra/TestTokens.sol";

interface ITokenHooks {
    function beforeSend(address from, address to, uint256 amount) external;
    function afterReceive(address from, address to, uint256 amount) external;
}

/// @notice Calls the sender before a transfer and the receiver after it, like ERC-777.
contract CallbackToken is PlainToken {
    mapping(address account => bool) public wantsCalls;

    constructor() PlainToken("Callback Token", "CALL", 18) {}

    function setCalls(bool wanted) external {
        wantsCalls[msg.sender] = wanted;
    }

    function _update(address from, address to, uint256 amount) internal override {
        if (wantsCalls[from]) ITokenHooks(from).beforeSend(from, to, amount);
        super._update(from, to, amount);
        if (wantsCalls[to]) ITokenHooks(to).afterReceive(from, to, amount);
    }
}

/// @notice Returns false instead of failing when `broken` is set.
contract FalseToken is PlainToken {
    bool public broken;

    constructor() PlainToken("False Token", "FALSE", 18) {}

    function setBroken(bool value) external {
        broken = value;
    }

    function transfer(address to, uint256 amount) public override returns (bool) {
        return !broken && super.transfer(to, amount);
    }

    function transferFrom(address from, address to, uint256 amount) public override returns (bool) {
        return !broken && super.transferFrom(from, to, amount);
    }
}

/// @notice Lets a test take tokens from any account, like a rebase or a seizure by the issuer.
contract SeizableToken is PlainToken {
    constructor() PlainToken("Seizable Token", "SEIZE", 18) {}

    function seize(address from, uint256 amount) external {
        _burn(from, amount);
    }
}

/// @notice Refuses to move more than `limit` at once.
contract LimitedToken is PlainToken {
    uint256 public limit = type(uint256).max;

    error AboveLimit();

    constructor() PlainToken("Limited Token", "LIMIT", 18) {}

    function setLimit(uint256 value) external {
        limit = value;
    }

    function _update(address from, address to, uint256 amount) internal override {
        if (from != address(0) && amount > limit) revert AboveLimit();
        super._update(from, to, amount);
    }
}

/// @notice Burns 1% of what is sent, on top of the amount.
contract SurchargeToken is PlainToken {
    constructor() PlainToken("Surcharge Token", "TOP", 18) {}

    function _update(address from, address to, uint256 amount) internal override {
        super._update(from, to, amount);
        if (from != address(0) && to != address(0)) super._update(from, address(0), amount / 100);
    }
}

/// @notice Burns 1% out of every transfer, but only after the issuer has switched that on.
contract LateFeeToken is PlainToken {
    bool public charging;

    constructor() PlainToken("Late Fee Token", "LATE", 18) {}

    function startCharging() external {
        charging = true;
    }

    function _update(address from, address to, uint256 amount) internal override {
        uint256 fee = !charging || from == address(0) || to == address(0) ? 0 : amount / 100;
        super._update(from, to, amount - fee);
        if (fee > 0) super._update(from, address(0), fee);
    }
}

/// @notice An NFT. It shares `transferFrom` and `balanceOf` with a token, but it has no `transfer`.
contract TestNft is ERC721 {
    constructor() ERC721("Test NFT", "NFT") {}

    function mint(address to, uint256 id) external {
        _mint(to, id);
    }
}
