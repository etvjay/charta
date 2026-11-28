// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IZKVerifier} from "../interfaces/IZKVerifier.sol";

interface IDealClaimPlonkVerifier {
    function verifyProof(uint256[24] calldata _proof, uint256[6] calldata _pubSignals) external view returns (bool);
}

/// @title ZKDealVerifierAdapter
/// @notice Adapts the snarkjs PLONK deal-claim verifier (6 public signals) to IZKVerifier.
///         Proof bytes are abi.encode(uint256[24]) in snarkjs order.
contract ZKDealVerifierAdapter is IZKVerifier {
    uint256 internal constant SNARK_SCALAR_FIELD =
        21888242871839275222246405745257275088548364400416034343698204186575808495617;

    IDealClaimPlonkVerifier public immutable plonk;

    constructor(address _plonk) {
        require(_plonk != address(0), "ZERO_VERIFIER");
        plonk = IDealClaimPlonkVerifier(_plonk);
    }

    function verifyProof(
        bytes calldata proof,
        bytes32[] calldata publicInputs
    ) external view override returns (bool) {
        if (publicInputs.length != 6 || proof.length != 768) return false;

        uint256[6] memory signals;
        for (uint256 i = 0; i < 6; ++i) {
            uint256 val = uint256(publicInputs[i]);
            if (val >= SNARK_SCALAR_FIELD) return false;
            signals[i] = val;
        }

        uint256[24] memory p = abi.decode(proof, (uint256[24]));
        return plonk.verifyProof(p, signals);
    }
}
