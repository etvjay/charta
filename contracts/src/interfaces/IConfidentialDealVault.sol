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
    error InvalidDealId();
    error InvalidTransferDigest();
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
    error TooManyLegSigners();
    error InsufficientApprovals();
    error CommitmentNotActive();
    error CommitmentLegMismatch();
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

    /// @dev Approvals are per transfer. transferDigest is the value returned by joinSplitApprovalDigest
    ///      or claimApprovalDigest for the exact transfer the signer approved.
    event TransferApproved(
        bytes32 indexed dealId,
        uint8 indexed legIndex,
        bytes32 indexed transferDigest,
        address signer,
        uint8 approvalCount,
        uint8 threshold
    );

    /// @dev Omits the spent commitment, so the event alone does not link a spend to the event that created its note.
    event NoteSpent(bytes32 indexed dealId, uint8 indexed legIndex, bytes32 nullifier);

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

    /// @notice Creates and funds a deal. Clients MUST derive dealId as
    ///         keccak256(abi.encode(msg.sender, dealSalt)) with the top 3 bits cleared; any other dealId
    ///         reverts InvalidDealId. Namespacing by sender stops third parties from front-running or squatting a dealId.
    function createAndFundDeal(
        bytes32 dealId,
        bytes32 dealSalt,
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

    /// @notice Records that the caller approves one exact transfer on a leg. The digest must come from
    ///         joinSplitApprovalDigest or claimApprovalDigest. An approval never covers any other transfer.
    function approveTransfer(bytes32 dealId, uint8 legIndex, bytes32 transferDigest) external;

    /// @notice Pays a leg's commitment to a one-time stealth address. Needs threshold approvals of claimApprovalDigest.
    function claimToStealth(
        bytes32 dealId,
        uint8 legIndex,
        address stealthAddress,
        uint256 amount,
        bytes32 salt
    ) external;

    /// @notice Gasless variant of claimToStealth: the actor signs an EIP-712 ClaimToStealth message.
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

    /// @notice Spends one note into two encrypted output notes, verified by the JoinSplit PLONK proof.
    ///         Needs threshold approvals of joinSplitApprovalDigest for these exact arguments.
    function transferConfidentialNoteWithZKProof(
        bytes32 dealId,
        uint8 legIndex,
        bytes32 inCommitment,
        bytes32 inNullifier,
        bytes32[2] calldata outCommitments,
        bytes[2] calldata encryptedNotes,
        bytes calldata proof
    ) external;

    /// @notice Pays a leg's commitment to a stealth address, verified by the deal-claim PLONK proof.
    ///         Needs threshold approvals of claimApprovalDigest for these exact arguments.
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

    /// @notice Digest a signer approves to authorize one JoinSplit transfer.
    function joinSplitApprovalDigest(
        bytes32 dealId,
        uint8 legIndex,
        bytes32 inCommitment,
        bytes32 inNullifier,
        bytes32[2] calldata outCommitments,
        bytes[2] calldata encryptedNotes
    ) external pure returns (bytes32);

    /// @notice Digest a signer approves to authorize one claim: the exact commitment, nullifier, destination, and amount.
    function claimApprovalDigest(
        bytes32 dealId,
        uint8 legIndex,
        bytes32 commitment,
        bytes32 nullifier,
        address stealthAddress,
        uint256 amount
    ) external pure returns (bytes32);

    function getDeal(bytes32 dealId) external view returns (Deal memory);
    function getMandate(bytes32 dealId, address actor) external view returns (AuthorityMandate memory);
    function isCommitmentActive(bytes32 dealId, bytes32 commitment) external view returns (bool);
    function isNullifierSpent(bytes32 nullifier) external view returns (bool);
    function getLegThreshold(bytes32 dealId, uint8 legIndex) external view returns (uint8);
    function getTransferApprovalCount(bytes32 dealId, uint8 legIndex, bytes32 transferDigest) external view returns (uint8);
}
