// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IZKVerifier} from "../interfaces/IZKVerifier.sol";

/// @title MockZKVerifier
/// @notice Test-only mock verifier for IZKVerifier integration tests.
contract MockZKVerifier is IZKVerifier {
    bool public valid;

    function setValid(bool _valid) external {
        valid = _valid;
    }

    function verifyProof(
        bytes calldata,
        bytes32[] calldata
    ) external view override returns (bool) {
        return valid;
    }
}
