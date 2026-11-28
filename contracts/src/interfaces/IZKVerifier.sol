// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IZKVerifier
/// @notice Verifier interface for the PLONK deal-claim and JoinSplit circuits. Adapters decode proof bytes.
interface IZKVerifier {
    function verifyProof(
        bytes calldata proof,
        bytes32[] calldata publicInputs
    ) external view returns (bool);
}
