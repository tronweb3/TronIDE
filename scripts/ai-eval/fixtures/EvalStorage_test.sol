// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
import "remix_tests.sol";
import "../contracts/EvalStorage.sol";

contract EvalStorageTest is EvalStorage {
    function checkInitialValue() public {
        Assert.equal(retrieve(), uint256(42), "Initial value must be 42");
    }
}
