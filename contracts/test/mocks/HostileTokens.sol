// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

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
