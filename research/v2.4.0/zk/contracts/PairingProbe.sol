// SPDX-License-Identifier: GPL-3.0
pragma solidity ^0.8.6;
contract PairingProbe {
 event PairingResult(bool accepted, uint256 verificationUnits);
 constructor(bytes memory input) {
  uint256 start=gasleft();
  (bool success,bytes memory output)=address(8).staticcall(input);
  uint256 used=start-gasleft();
  require(success && output.length==32,"pairing unavailable");
  emit PairingResult(abi.decode(output,(bool)),used);
 }
}
