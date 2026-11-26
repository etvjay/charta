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

    struct AuthorityMandate {
        uint256 legMask;
        uint256 maxAmount;
        uint256 spentAmount;
        uint64 expiresAt;
        bool revoked;
    }

    error InvalidToken();
    error InvalidAmount();
    error InvalidDealRoot();
    error InvalidExpiry();
    error InvalidCommitments();
    error InvalidRecipient();
    error InvalidLegIndex();
    error DealAlreadyExists();
    error DealNotFound();
    error DealCancelled();
    error DealNotExpired();
    error UnauthorizedOriginator();
    error UnauthorizedMandate();
    error MandateRevokedError();
    error MandateExpired();
    error ExceedsMandateCap();
    error DuplicateSignerApproval();
    error InsufficientApprovals();
    error CommitmentNotActive();
    error NullifierAlreadySpent();
    error ZKVerifierNotSet();
    error InvalidZKProof();
    error InvalidSignature();
    error SignatureExpired();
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

    event MandateGranted(
        bytes32 indexed dealId,
        address indexed actor,
        uint256 legMask,
        uint256 maxAmount,
        uint64 expiresAt
    );

    event MandateRevoked(bytes32 indexed dealId, address indexed actor);

    event LegApproved(
        bytes32 indexed dealId,
        uint8 indexed legIndex,
        address indexed signer,
        uint8 approvalCount,
        uint8 threshold
    );

    event NoteSpent(
        bytes32 indexed dealId,
        uint8 indexed legIndex,
        bytes32 indexed commitment,
        bytes32 nullifier
    );

    event ConfidentialNoteCreated(
        bytes32 indexed dealId,
        uint8 indexed legIndex,
        bytes32 indexed commitment
    );

    event EncryptedNoteCreated(
        bytes32 indexed dealId,
        uint8 indexed legIndex,
        bytes32 indexed commitment,
        bytes encryptedNote
    );

    event ConfidentialReceiptAnchored(
        bytes32 indexed dealId,
        uint8 indexed legIndex,
        bytes32 indexed nullifier,
        bytes32 dealRoot,
        uint256 amount
    );

    event DealRefunded(bytes32 indexed dealId, address indexed originator, uint256 amount);

    function createAndFundDeal(
        bytes32 dealId,
        bytes32 dealRoot,
        uint256 totalAmount,
        uint64 expiresAt,
        bytes32[] calldata commitments,
        uint8[] calldata legThresholds
    ) external;

    function grantMandate(
        bytes32 dealId,
        address actor,
        uint256 legMask,
        uint256 maxAmount,
        uint64 expiresAt
    ) external;

    function revokeMandate(bytes32 dealId, address actor) external;

    function approveLeg(bytes32 dealId, uint8 legIndex) external;

    function claimToStealth(
        bytes32 dealId,
        uint8 legIndex,
        address stealthAddress,
        uint256 amount,
        bytes32 salt
    ) external;

    function claimToStealthBySig(
        bytes32 dealId,
        uint8 legIndex,
        address stealthAddress,
        uint256 amount,
        bytes32 salt,
        address actor,
        uint256 deadline,
        bytes calldata signature
    ) external;

    function transferConfidentialNote(
        bytes32 dealId,
        uint8 legIndex,
        address currentRecipient,
        uint256 inputAmount,
        bytes32 inputSalt,
        address[] calldata outputRecipients,
        uint256[] calldata outputAmounts,
        bytes32[] calldata outputSalts
    ) external;

    function setZKVerifier(address verifier) external;

    function setJoinSplitVerifier(address verifier) external;

    function transferConfidentialNoteWithZKProof(
        bytes32 dealId,
        uint8 legIndex,
        bytes32 inCommitment,
        bytes32 inNullifier,
        bytes32[2] calldata outCommitments,
        bytes[2] calldata encryptedNotes,
        bytes calldata proof
    ) external;

    function claimWithZKProof(
        bytes32 dealId,
        uint8 legIndex,
        bytes32 commitment,
        bytes32 nullifier,
        address stealthAddress,
        uint256 amount,
        bytes calldata proof,
        bytes32[] calldata publicInputs
    ) external;

    function refundExpiredDeal(bytes32 dealId) external;

    function getDeal(bytes32 dealId) external view returns (Deal memory);
    function getMandate(bytes32 dealId, address actor) external view returns (AuthorityMandate memory);
    function isCommitmentActive(bytes32 dealId, bytes32 commitment) external view returns (bool);
    function isNullifierSpent(bytes32 nullifier) external view returns (bool);
    function getLegThreshold(bytes32 dealId, uint8 legIndex) external view returns (uint8);
    function getLegApprovalCount(bytes32 dealId, uint8 legIndex) external view returns (uint8);
}
