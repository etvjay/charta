pragma circom 2.1.0;

include "node_modules/circomlib/circuits/poseidon.circom";
include "node_modules/circomlib/circuits/bitify.circom";

template DealClaim() {
    // Public inputs matching ConfidentialDealVault.claimWithZKProof publicInputs[0..5]
    signal input dealId;
    signal input commitment;
    signal input nullifier;
    signal input amount;
    signal input legIndex;
    signal input stealthAddress;

    // Private witnesses
    signal input salt;
    signal input stealthSecret;

    // 1. Range-check amount to 64 bits (6-decimal QUSDC, prevents field wraparound)
    component amountBits = Num2Bits(64);
    amountBits.in <== amount;

    // 2. Verify commitment = Poseidon(dealId, legIndex, stealthAddress, amount, salt)
    component commitHasher = Poseidon(5);
    commitHasher.inputs[0] <== dealId;
    commitHasher.inputs[1] <== legIndex;
    commitHasher.inputs[2] <== stealthAddress;
    commitHasher.inputs[3] <== amount;
    commitHasher.inputs[4] <== salt;
    commitHasher.out === commitment;

    // 3. Verify nullifier = Poseidon(commitment, stealthSecret)
    component nullHasher = Poseidon(2);
    nullHasher.inputs[0] <== commitment;
    nullHasher.inputs[1] <== stealthSecret;
    nullHasher.out === nullifier;
}

component main { public [dealId, commitment, nullifier, amount, legIndex, stealthAddress] } = DealClaim();
