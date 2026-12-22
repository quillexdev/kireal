// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Script} from "forge-std/Script.sol";
import {KirealLocks} from "../src/KirealLocks.sol";
import {KirealMath} from "../src/KirealMath.sol";
import {KirealReports} from "../src/KirealReports.sol";

/// @notice Deploys the three contracts as the first three transactions of a new wallet, so that their addresses are
///         known before the wallet has any funds. The key comes from the environment, never from an argument.
///         If an earlier run stopped halfway, this one continues with the next nonce.
contract Deploy is Script {
    error WrongChain(uint256 actual, uint256 expected);
    error WrongNonce(uint64 nonce);
    error Missing(address expected);

    function run() external returns (address math, address locks, address reports) {
        uint256 expected = vm.envUint("CHAIN_ID");
        if (block.chainid != expected) revert WrongChain(block.chainid, expected);
        uint256 key = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address deployer = vm.addr(key);
        uint64 nonce = vm.getNonce(deployer);
        if (nonce > 2) revert WrongNonce(nonce);

        math = vm.computeCreateAddress(deployer, 0);
        locks = vm.computeCreateAddress(deployer, 1);
        reports = vm.computeCreateAddress(deployer, 2);
        if (nonce > 0) _exists(math);
        if (nonce > 1) _exists(locks);

        vm.startBroadcast(key);
        if (nonce == 0) new KirealMath();
        if (nonce < 2) new KirealLocks();
        new KirealReports();
        vm.stopBroadcast();

        _exists(math);
        _exists(locks);
        _exists(reports);
    }

    function _exists(address expected) private view {
        if (expected.code.length == 0) revert Missing(expected);
    }
}
