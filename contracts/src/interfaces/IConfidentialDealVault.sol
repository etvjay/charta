// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IConfidentialDealVault {
    struct Deal {
        address originator;
        bytes32 dealRoot;
        uint256 totalFunded;
        uint256 remainingBalance;
        uint64 expiresAt;
        uint8 legCount;
        bool cancelled;
    }

    error InvalidToken();
    error InvalidAmount();
    error InvalidExpiry();
    error InvalidCommitments();
    error DealAlreadyExists();
    error DealNotFound();
    error TransferFailed();
    error ReentrancyBlocked();

    event DealFunded(
        bytes32 indexed dealId,
        address indexed originator,
        bytes32 indexed dealRoot,
        uint256 totalFunded,
        uint8 legCount,
        uint64 expiresAt
    );

    function createAndFundDeal(
        bytes32 dealId,
        bytes32 dealRoot,
        uint256 totalAmount,
        uint64 expiresAt,
        bytes32[] calldata commitments,
        uint8[] calldata legThresholds
    ) external;

    function getDeal(bytes32 dealId) external view returns (Deal memory);

    function isCommitmentActive(bytes32 dealId, bytes32 commitment) external view returns (bool);

    function getLegThreshold(bytes32 dealId, uint8 legIndex) external view returns (uint8);
}
