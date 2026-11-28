// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IZKVerifier} from "../interfaces/IZKVerifier.sol";

interface IJoinSplitPlonkVerifier {
    function verifyProof(uint256[24] calldata _proof, uint256[7] calldata _pubSignals) external view returns (bool);
}

/// @title JoinSplitVerifierAdapter
/// @notice Adapts the snarkjs PLONK JoinSplit verifier (7 public signals) to IZKVerifier.
///         Proof bytes are abi.encode(uint256[24]) in snarkjs order. Signals are
///         dealId, legIndex, inCommitment, inNullifier, outCommitment0, outCommitment1, notesHash.
contract JoinSplitVerifierAdapter is IZKVerifier {
    uint256 internal constant SNARK_SCALAR_FIELD =
        21888242871839275222246405745257275088548364400416034343698204186575808495617;

    IJoinSplitPlonkVerifier public immutable plonk;

    constructor(address _plonk) {
        require(_plonk != address(0), "ZERO_VERIFIER");
        plonk = IJoinSplitPlonkVerifier(_plonk);
    }

    function verifyProof(
        bytes calldata proof,
        bytes32[] calldata publicInputs
    ) external view override returns (bool) {
        if (publicInputs.length != 7 || proof.length != 768) return false;

        uint256[7] memory signals;
        for (uint256 i = 0; i < 7; ++i) {
            uint256 val = uint256(publicInputs[i]);
            if (val >= SNARK_SCALAR_FIELD) return false;
            signals[i] = val;
        }

        uint256[24] memory p = abi.decode(proof, (uint256[24]));
        return plonk.verifyProof(p, signals);
    }
}
