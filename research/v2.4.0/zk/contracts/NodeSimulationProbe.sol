// SPDX-License-Identifier: GPL-3.0
pragma solidity ^0.8.6;
import "./Groth16Verifier.sol";

/// @notice RESEARCH ONLY: execute constructor through triggerconstantcontract.
/// This is simulation, not signing, deployment or broadcasting a transaction.
contract NodeSimulationProbe {
    event VerificationResult(uint8 mode, bool accepted, uint256 verificationUnits);

    constructor(
        uint8 mode,
        uint256[2] memory a,
        uint256[2][2] memory b,
        uint256[2] memory c,
        uint256[1] memory publicSignals
    ) {
        require(mode < 4, "invalid research mode");
        Groth16Verifier verifier = new Groth16Verifier();
        // Control: same contract creation, no pairing computation.
        if (mode == 3) { emit VerificationResult(mode, false, 0); return; }
        if (mode == 1) { a[0] = 0; a[1] = 0; }
        if (mode == 2) { publicSignals[0] += 1; }
        uint256 beforeVerification = gasleft();
        bool accepted = verifier.verifyProof(a, b, c, publicSignals);
        uint256 used = beforeVerification - gasleft();
        require(accepted == (mode == 0), "unexpected verification result");
        emit VerificationResult(mode, accepted, used);
    }
}
