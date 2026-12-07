// SPDX-License-Identifier: GPL-3.0
pragma solidity ^0.8.6;

import "./Groth16Verifier.sol";

/// @notice EDUCATIONAL ONLY. This checks knowledge, not identity or authorization.
/// Proofs are replayable. Do not attach funds, rewards, access control or login.
/// This local single-party setup is NOT production-trusted.
contract SecretProofDemo is Groth16Verifier {
    // The VERIFIER fixes the statement, rather than accepting an arbitrary hash.
    uint256 public constant EXPECTED_COMMITMENT = 1152541386691418023025490398132278928146681214419968046653901411697209239060;

    function verifyForDemo(
        uint256[2] calldata a,
        uint256[2][2] calldata b,
        uint256[2] calldata c
    ) external view returns (bool) {
        uint256[1] memory publicSignals = [EXPECTED_COMMITMENT];
        return this.verifyProof(a, b, c, publicSignals);
    }
}
