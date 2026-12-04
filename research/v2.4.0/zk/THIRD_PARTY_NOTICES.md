# Third-party notices

This educational template is distributed under GPL-3.0; see LICENSE. It is not audited production software.

- **snarkjs 0.7.6**: https://github.com/iden3/snarkjs/tree/v0.7.6 — GPL-3.0. The generated verifier retains the upstream notice. Corresponding source and package license are available from the linked version and locked npm package. This research package does not ship a browser bundle.
- **Circom 2.2.3**: https://github.com/iden3/circom/releases/tag/v2.2.3 — compiler used to create the included WASM circuit in the preceding educational template. Source circuit is included at `circuits/secret.circom`. The platform-specific compiler binary is not included; this study reruns the proof and TVM tests using the supplied artifacts.
- **circomlib 2.0.5 / circomlibjs 0.1.7**: https://github.com/iden3/circomlib and https://github.com/iden3/circomlibjs — Poseidon and circuit-building dependencies. Install exact packages through package-lock.json for their source and notices.
- **solc 0.8.37**, **ethers 6.17.0**, **@tvmjs/* 1.0.0**: development/test dependencies, not deployed as cloud services. Their package-specific licenses remain applicable.

The local circuit ceremony is demo-only. No claim of audited trusted setup, mainnet compatibility, production security, or official TronIDE integration is made.
