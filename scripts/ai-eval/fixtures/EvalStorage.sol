// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

contract EvalStorage {
    uint256 private number = 0;
    function store(uint256 value) public { number = value; }
    function retrieve() public view returns (uint256) { return number; }
}
