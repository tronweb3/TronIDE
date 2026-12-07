pragma circom 2.2.3;

include "../node_modules/circomlib/circuits/poseidon.circom";
include "../node_modules/circomlib/circuits/bitify.circom";

// Statement: I know a private 248-bit secret whose Poseidon hash equals
// the PUBLIC commitment selected by the verifier. Never expose secret as output.
template SecretKnowledge() {
    signal input secret;
    signal input commitment;

    component range = Num2Bits(248);
    range.in <== secret;

    component hash = Poseidon(1);
    hash.inputs[0] <== secret;
    hash.out === commitment;
}

component main {public [commitment]} = SecretKnowledge();
