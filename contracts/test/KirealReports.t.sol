// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {KirealReports} from "../src/KirealReports.sol";

contract KirealReportsTest is Test {
    KirealReports private reports;
    address private alice = makeAddr("alice");
    address private bob = makeAddr("bob");
    address private token = makeAddr("token");
    bytes32 private constant HASH = keccak256("report");

    function setUp() public {
        vm.warp(1_800_000_000);
        reports = new KirealReports();
    }

    function test_version() public view {
        assertEq(reports.VERSION(), 1);
    }

    function test_nothingIsAnchoredAtFirst() public view {
        (address by, uint64 at) = reports.firstAnchor(HASH);
        assertEq(by, address(0));
        assertEq(at, 0);
        assertFalse(reports.hasAnchored(HASH, alice));
    }

    function test_firstAnchorStays() public {
        vm.expectEmit(address(reports));
        emit KirealReports.ReportAnchored(HASH, token, alice, 123, true);
        vm.prank(alice);
        reports.anchor(HASH, token, 123);

        vm.warp(vm.getBlockTimestamp() + 1 days);
        vm.expectEmit(address(reports));
        emit KirealReports.ReportAnchored(HASH, token, bob, 456, false);
        vm.prank(bob);
        reports.anchor(HASH, token, 456);

        (address by, uint64 at) = reports.firstAnchor(HASH);
        assertEq(by, alice);
        assertEq(at, 1_800_000_000);
        assertTrue(reports.hasAnchored(HASH, alice));
        assertTrue(reports.hasAnchored(HASH, bob));
    }

    function test_sameAccountCannotAnchorTwice() public {
        vm.startPrank(alice);
        reports.anchor(HASH, token, 1);
        vm.expectRevert(KirealReports.AlreadyAnchored.selector);
        reports.anchor(HASH, token, 2);
        reports.anchor(keccak256("another"), token, 2);
        vm.stopPrank();
    }

    function test_refusesEmptyValues() public {
        vm.expectRevert(KirealReports.InvalidReport.selector);
        reports.anchor(bytes32(0), token, 1);
        vm.expectRevert(KirealReports.InvalidReport.selector);
        reports.anchor(HASH, address(0), 1);
    }

    function testFuzz_firstAnchorNeverChanges(bytes32 hash, address first, address second, uint32 later) public {
        vm.assume(hash != bytes32(0) && first != second);
        vm.prank(first);
        reports.anchor(hash, token, 1);
        vm.warp(vm.getBlockTimestamp() + later);
        vm.prank(second);
        reports.anchor(hash, token, 2);
        (address by, uint64 at) = reports.firstAnchor(hash);
        assertEq(by, first);
        assertEq(at, 1_800_000_000);
    }
}
