// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice A plain token that anyone can mint. Every token here is for tests only, never for mainnet.
contract PlainToken is ERC20 {
    uint8 private immutable _decimals;

    constructor(string memory name_, string memory symbol_, uint8 decimals_) ERC20(name_, symbol_) {
        _decimals = decimals_;
    }

    function decimals() public view override returns (uint8) {
        return _decimals;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function burn(uint256 amount) external {
        _burn(msg.sender, amount);
    }
}

/// @notice Burns 1% of every transfer.
contract FeeToken is PlainToken {
    constructor() PlainToken("Fee Token", "FEE", 18) {}

    function _update(address from, address to, uint256 amount) internal override {
        uint256 fee = from == address(0) || to == address(0) ? 0 : amount / 100;
        super._update(from, to, amount - fee);
        if (fee > 0) super._update(from, address(0), fee);
    }
}

/// @notice A plain token that answers questions in ways no honest one would, as soon as it's told to.
contract RudeToken is PlainToken {
    enum Manners {
        Good,
        /// Returns as many zeros as five million gas can buy.
        Endless,
        /// Uses up all gas that it gets.
        Greedy
    }

    Manners private _texts;
    Manners private _balances;

    constructor(string memory name_, string memory symbol_) PlainToken(name_, symbol_, 18) {}

    function behave(Manners texts, Manners balances) external {
        (_texts, _balances) = (texts, balances);
    }

    function name() public view override returns (string memory) {
        _answer(_texts);
        return super.name();
    }

    function symbol() public view override returns (string memory) {
        _answer(_texts);
        return super.symbol();
    }

    function balanceOf(address account) public view override returns (uint256) {
        _answer(_balances);
        return super.balanceOf(account);
    }

    function _answer(Manners manners) private pure {
        if (manners == Manners.Endless) {
            assembly ("memory-safe") {
                return(0x80, 1400000)
            }
        }
        if (manners == Manners.Greedy) {
            assembly ("memory-safe") {
                invalid()
            }
        }
    }
}

/// @notice An old style token whose transfers return nothing.
contract NoReturnToken {
    string public constant name = "No Return Token";
    string public constant symbol = "NORET";
    uint8 public constant decimals = 6;
    uint256 public totalSupply;

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Approval(address indexed owner, address indexed spender, uint256 amount);
    event Transfer(address indexed from, address indexed to, uint256 amount);

    function mint(address to, uint256 amount) external {
        totalSupply += amount;
        balanceOf[to] += amount;
        emit Transfer(address(0), to, amount);
    }

    function approve(address spender, uint256 amount) external {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
    }

    function transfer(address to, uint256 amount) external {
        _move(msg.sender, to, amount);
    }

    function transferFrom(address from, address to, uint256 amount) external {
        allowance[from][msg.sender] -= amount;
        _move(from, to, amount);
    }

    function _move(address from, address to, uint256 amount) private {
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        emit Transfer(from, to, amount);
    }
}
