// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

struct PoolKey {
    address currency0;
    address currency1;
    uint24 fee;
    int24 tickSpacing;
    address hooks;
}

struct SwapParams {
    bool zeroForOne;
    int256 amountSpecified;
    uint160 sqrtPriceLimitX96;
}

interface IPoolManagerTake {
    function take(address currency, address to, uint256 amount) external;
}

/// @notice A Uniswap v4 hook that keeps 2% of what every swap pays out. Its address needs the bits for afterSwap
///         (1 << 6) and for changing the amounts there (1 << 2). For test networks only.
contract FeeHook {
    IPoolManagerTake private immutable _manager;

    constructor(address manager) {
        _manager = IPoolManagerTake(manager);
    }

    function afterSwap(address, PoolKey calldata key, SwapParams calldata params, int256 delta, bytes calldata)
        external
        returns (bytes4, int128)
    {
        require(msg.sender == address(_manager), "not the manager");
        // The side that the swapper didn't specify. For an exact input that is the output.
        bool isCurrency1 = (params.amountSpecified < 0) == params.zeroForOne;
        int128 amount = isCurrency1 ? int128(delta) : int128(delta >> 128);
        uint256 size = amount < 0 ? uint256(-int256(amount)) : uint256(int256(amount));
        uint256 fee = size * 2 / 100;
        _manager.take(isCurrency1 ? key.currency1 : key.currency0, address(this), fee);
        return (FeeHook.afterSwap.selector, int128(int256(fee)));
    }

    receive() external payable {}
}

/// @notice A hook that only counts swaps. It can't change them, because its address has just the afterSwap bit (1 << 6).
contract CountingHook {
    uint256 public swaps;

    function afterSwap(address, PoolKey calldata, SwapParams calldata, int256, bytes calldata)
        external
        returns (bytes4, int128)
    {
        ++swaps;
        return (CountingHook.afterSwap.selector, 0);
    }
}

/// @notice Deploys code at an address that depends only on the code and the salt.
contract Create2Deployer {
    event Deployed(address indexed at);

    error DeployFailed();

    function deploy(bytes32 salt, bytes calldata code) external returns (address at) {
        bytes memory initCode = code;
        assembly ("memory-safe") {
            at := create2(0, add(initCode, 0x20), mload(initCode), salt)
        }
        if (at == address(0)) revert DeployFailed();
        emit Deployed(at);
    }
}
