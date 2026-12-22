// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {KirealMath} from "../src/KirealMath.sol";

/// @notice Calls KirealMath with the inputs of script/parity-cases.mjs: every canonical vector and 10,000 random inputs
///         for each formula. The answers, and the inputs that are refused, have to be the same as the engine's.
contract MathParityTest is Test {
    KirealMath private math = new KirealMath();

    function test_version() public view {
        assertEq(math.VERSION(), 1);
    }

    function test_mulDiv() public view {
        _compare("mulDiv", math.mulDiv.selector, 3, 1, 1000);
    }

    function test_mulDivUp() public view {
        _compare("mulDivUp", math.mulDivUp.selector, 3, 1, 1000);
    }

    function test_sqrtPriceAtTick() public view {
        _compare("sqrtPriceAtTick", math.sqrtPriceAtTick.selector, 1, 1, 100);
    }

    function test_tickAtSqrtPrice() public view {
        _compare("tickAtSqrtPrice", math.tickAtSqrtPrice.selector, 1, 1, 100);
    }

    function test_amount0Delta() public view {
        _compare("amount0Delta", math.amount0Delta.selector, 4, 1, 20);
    }

    function test_amount1Delta() public view {
        _compare("amount1Delta", math.amount1Delta.selector, 4, 1, 20);
    }

    function test_nextSqrtPriceFromInput() public view {
        _compare("nextSqrtPriceFromInput", math.nextSqrtPriceFromInput.selector, 4, 1, 1000);
    }

    function test_swapStep() public view {
        _compare("swapStep", math.swapStep.selector, 5, 4, 500);
    }

    function test_curveBuy() public view {
        _compare("curveBuy", math.curveBuy.selector, 5, 4, 500);
    }

    function test_curveSell() public view {
        _compare("curveSell", math.curveSell.selector, 6, 4, 500);
    }

    function test_vested() public view {
        _compare("vested", math.vested.selector, 5, 1, 20);
    }

    /// @dev A row has the inputs, one word that is 1 when the engine accepts them, and its answer.
    function _compare(string memory name, bytes4 selector, uint256 inputs, uint256 outputs, uint256 minRefused)
        private
        view
    {
        bytes memory file = vm.readFileBinary(string.concat("../engine/vectors/random/math-", name, ".bin"));
        uint256 size = (inputs + 1 + outputs) * 32;
        assertEq(file.length % size, 0, "the file has another shape");
        uint256 rows = file.length / size;
        assertGe(rows, 10_000);
        address target = address(math);
        bytes memory data = abi.encodePacked(selector, new bytes(inputs * 32));
        bytes memory answer = new bytes(outputs * 32);
        uint256 refused;
        for (uint256 i; i < rows; ++i) {
            bool ok;
            bool expected;
            bool same;
            assembly ("memory-safe") {
                let start := add(add(file, 32), mul(i, size))
                let inputSize := mul(inputs, 32)
                let outputSize := mul(outputs, 32)
                mcopy(add(data, 36), start, inputSize)
                ok := staticcall(gas(), target, add(data, 32), mload(data), 0, 0)
                expected := mload(add(start, inputSize))
                if ok {
                    if eq(returndatasize(), outputSize) {
                        returndatacopy(add(answer, 32), 0, outputSize)
                        same := eq(
                            keccak256(add(answer, 32), outputSize),
                            keccak256(add(add(start, inputSize), 32), outputSize)
                        )
                    }
                }
            }
            if (ok != expected) {
                revert(
                    string.concat(name, ok ? " accepts" : " refuses", " row ", vm.toString(i), ": ", vm.toString(data))
                );
            }
            if (ok && !same) {
                revert(string.concat(name, " differs in row ", vm.toString(i), ": ", vm.toString(data)));
            }
            if (!ok) ++refused;
        }
        assertGe(refused, minRefused, "too few inputs that both refuse");
        assertGe(rows - refused, rows / 4, "too few inputs that both accept");
    }
}
