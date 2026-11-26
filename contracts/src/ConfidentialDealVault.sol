// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IConfidentialDealVault} from "./interfaces/IConfidentialDealVault.sol";

interface IERC20Minimal {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

/// @title ConfidentialDealVault
/// @notice Anchors one canonical dealRoot + opaque leg commitments per deal and holds 6-decimal QUSDC escrow.
contract ConfidentialDealVault is IConfidentialDealVault {
    IERC20Minimal public immutable settlementToken;

    uint256 private _locked = 1;

    mapping(bytes32 => Deal) private _deals;
    mapping(bytes32 => mapping(bytes32 => bool)) private _activeCommitments;
    mapping(bytes32 => mapping(uint8 => uint8)) private _legThresholds;

    modifier nonReentrant() {
        if (_locked != 1) revert ReentrancyBlocked();
        _locked = 2;
        _;
        _locked = 1;
    }

    constructor(address token) {
        if (token == address(0)) revert InvalidToken();
        settlementToken = IERC20Minimal(token);
    }

    /// @inheritdoc IConfidentialDealVault
    function createAndFundDeal(
        bytes32 dealId,
        bytes32 dealRoot,
        uint256 totalAmount,
        uint64 expiresAt,
        bytes32[] calldata commitments,
        uint8[] calldata legThresholds
    ) external nonReentrant {
        if (totalAmount == 0) revert InvalidAmount();
        if (expiresAt <= block.timestamp) revert InvalidExpiry();
        if (
            commitments.length == 0 ||
            commitments.length > 255 ||
            commitments.length != legThresholds.length
        ) {
            revert InvalidCommitments();
        }
        if (_deals[dealId].originator != address(0)) revert DealAlreadyExists();

        uint8 legCount = uint8(commitments.length);
        _deals[dealId] = Deal({
            originator: msg.sender,
            dealRoot: dealRoot,
            totalFunded: totalAmount,
            remainingBalance: totalAmount,
            expiresAt: expiresAt,
            legCount: legCount,
            cancelled: false
        });

        for (uint8 i = 0; i < legCount; ++i) {
            bytes32 commitment = commitments[i];
            if (commitment == bytes32(0) || _activeCommitments[dealId][commitment]) {
                revert InvalidCommitments();
            }
            if (legThresholds[i] == 0) revert InvalidCommitments();
            _activeCommitments[dealId][commitment] = true;
            _legThresholds[dealId][i] = legThresholds[i];
        }

        // Pull QUSDC after state updates (CEI)
        uint256 balBefore = settlementToken.balanceOf(address(this));
        bool ok = settlementToken.transferFrom(msg.sender, address(this), totalAmount);
        if (!ok || settlementToken.balanceOf(address(this)) - balBefore < totalAmount) {
            revert TransferFailed();
        }

        emit DealFunded(dealId, msg.sender, dealRoot, totalAmount, legCount, expiresAt);
    }

    /// @inheritdoc IConfidentialDealVault
    function getDeal(bytes32 dealId) external view returns (Deal memory) {
        return _deals[dealId];
    }

    /// @inheritdoc IConfidentialDealVault
    function isCommitmentActive(bytes32 dealId, bytes32 commitment) external view returns (bool) {
        return _activeCommitments[dealId][commitment];
    }

    /// @inheritdoc IConfidentialDealVault
    function getLegThreshold(bytes32 dealId, uint8 legIndex) external view returns (uint8) {
        return _legThresholds[dealId][legIndex];
    }
}
