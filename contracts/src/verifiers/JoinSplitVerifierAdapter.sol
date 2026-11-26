// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IZKVerifier} from "../interfaces/IZKVerifier.sol";
import {JoinSplitGroth16Verifier} from "./JoinSplitVerifier.sol";

/// @title JoinSplitVerifierAdapter
/// @notice Adapts JoinSplitGroth16Verifier (6 public signals, zero amounts/addresses) to IZKVerifier.
contract JoinSplitVerifierAdapter is IZKVerifier {
    JoinSplitGroth16Verifier public immutable groth16;
    uint256 internal constant SNARK_SCALAR_FIELD =
        21888242871839275222246405745257275088548364400416034343698204186575808495617;

    constructor(address _groth16) {
        require(_groth16 != address(0), "ZERO_VERIFIER");
        groth16 = JoinSplitGroth16Verifier(_groth16);
    }

    function verifyProof(
        bytes calldata proof,
        bytes32[] calldata publicInputs
    ) external view override returns (bool) {
        if (publicInputs.length != 6 || proof.length < 256) return false;

        uint256[6] memory signals;
        for (uint256 i = 0; i < 6; ++i) {
            uint256 val = uint256(publicInputs[i]);
            if (val >= SNARK_SCALAR_FIELD) return false;
            signals[i] = val;
        }

        (
            uint256[2] memory pA,
            uint256[2][2] memory pB,
            uint256[2] memory pC
        ) = abi.decode(proof, (uint256[2], uint256[2][2], uint256[2]));

        return groth16.verifyProof(pA, pB, pC, signals);
    }
}
