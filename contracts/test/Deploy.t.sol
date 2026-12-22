// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {Deploy} from "../script/Deploy.s.sol";
import {KirealLocks} from "../src/KirealLocks.sol";
import {KirealMath} from "../src/KirealMath.sol";
import {KirealReports} from "../src/KirealReports.sol";

contract DeployTest is Test {
    uint256 private constant KEY = uint256(keccak256("a key that only this test uses"));
    address private deployer = vm.addr(KEY);
    Deploy private script;

    function setUp() public {
        vm.setEnv("DEPLOYER_PRIVATE_KEY", vm.toString(bytes32(KEY)));
        vm.setEnv("CHAIN_ID", vm.toString(block.chainid));
        script = new Deploy();
    }

    function test_deploysAtTheFirstThreeNonces() public {
        (address math, address locks, address reports) = script.run();
        assertEq(math, vm.computeCreateAddress(deployer, 0));
        assertEq(locks, vm.computeCreateAddress(deployer, 1));
        assertEq(reports, vm.computeCreateAddress(deployer, 2));
        assertEq(math.codehash, address(new KirealMath()).codehash);
        assertEq(locks.codehash, address(new KirealLocks()).codehash);
        assertEq(reports.codehash, address(new KirealReports()).codehash);
        assertEq(vm.getNonce(deployer), 3);

        // Running it again must not deploy anything.
        vm.expectRevert(abi.encodeWithSelector(Deploy.WrongNonce.selector, 3));
        script.run();
    }

    function test_continuesWhereItStopped() public {
        vm.prank(deployer);
        KirealMath first = new KirealMath();
        (address math, address locks, address reports) = script.run();
        assertEq(math, address(first));
        assertEq(KirealLocks(locks).VERSION(), 1);
        assertEq(KirealReports(reports).VERSION(), 1);
        assertEq(vm.getNonce(deployer), 3);
    }

    function test_refusesAWalletThatWasUsedForSomethingElse() public {
        vm.setNonce(deployer, 1);
        vm.expectRevert(abi.encodeWithSelector(Deploy.Missing.selector, vm.computeCreateAddress(deployer, 0)));
        script.run();
    }

    function test_refusesAnotherChain() public {
        uint256 expected = vm.getChainId();
        vm.chainId(4663);
        vm.expectRevert(abi.encodeWithSelector(Deploy.WrongChain.selector, 4663, expected));
        script.run();
    }
}
