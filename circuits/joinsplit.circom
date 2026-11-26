pragma circom 2.1.0;

include "node_modules/circomlib/circuits/poseidon.circom";
include "node_modules/circomlib/circuits/bitify.circom";

template JoinSplit1x2() {
    // Public inputs: ZERO amounts, ZERO addresses exposed on-chain
    signal input dealId;
    signal input legIndex;
    signal input inCommitment;
    signal input inNullifier;
    signal input outCommitment0;
    signal input outCommitment1;

    // Private witnesses
    signal input inAmount;
    signal input inStealthAddr;
    signal input inSalt;
    signal input inSecret;

    signal input outAmount0;
    signal input outStealthAddr0;
    signal input outSalt0;

    signal input outAmount1;
    signal input outStealthAddr1;
    signal input outSalt1;

    // 1. 64-bit range checks prevent negative / field-wraparound inflation
    component inBits = Num2Bits(64);
    inBits.in <== inAmount;
    component out0Bits = Num2Bits(64);
    out0Bits.in <== outAmount0;
    component out1Bits = Num2Bits(64);
    out1Bits.in <== outAmount1;

    // 2. Exact value conservation
    outAmount0 + outAmount1 === inAmount;

    // 3. Verify input commitment & nullifier
    component inHasher = Poseidon(5);
    inHasher.inputs[0] <== dealId;
    inHasher.inputs[1] <== legIndex;
    inHasher.inputs[2] <== inStealthAddr;
    inHasher.inputs[3] <== inAmount;
    inHasher.inputs[4] <== inSalt;
    inHasher.out === inCommitment;

    component nullHasher = Poseidon(2);
    nullHasher.inputs[0] <== inCommitment;
    nullHasher.inputs[1] <== inSecret;
    nullHasher.out === inNullifier;

    // 4. Verify output commitments
    component out0Hasher = Poseidon(5);
    out0Hasher.inputs[0] <== dealId;
    out0Hasher.inputs[1] <== legIndex;
    out0Hasher.inputs[2] <== outStealthAddr0;
    out0Hasher.inputs[3] <== outAmount0;
    out0Hasher.inputs[4] <== outSalt0;
    out0Hasher.out === outCommitment0;

    component out1Hasher = Poseidon(5);
    out1Hasher.inputs[0] <== dealId;
    out1Hasher.inputs[1] <== legIndex;
    out1Hasher.inputs[2] <== outStealthAddr1;
    out1Hasher.inputs[3] <== outAmount1;
    out1Hasher.inputs[4] <== outSalt1;
    out1Hasher.out === outCommitment1;
}

component main { public [dealId, legIndex, inCommitment, inNullifier, outCommitment0, outCommitment1] } = JoinSplit1x2();
