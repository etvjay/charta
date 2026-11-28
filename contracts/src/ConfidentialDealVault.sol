// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IConfidentialDealVault} from "./interfaces/IConfidentialDealVault.sol";
import {IZKVerifier} from "./interfaces/IZKVerifier.sol";

interface IERC20Minimal {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

/// @title ConfidentialDealVault
/// @notice Anchors one canonical dealRoot + opaque leg commitments per deal, enforces scoped
///         authority & per-transfer M-of-N approvals, and settles 6-decimal QUSDC confidentially.
contract ConfidentialDealVault is IConfidentialDealVault {
    IERC20Minimal public immutable settlementToken;
    IZKVerifier public immutable zkVerifier;
    IZKVerifier public immutable joinSplitVerifier;

    bytes32 public constant CLAIM_TYPEHASH = keccak256(
        "ClaimToStealth(bytes32 dealId,uint8 legIndex,address stealthAddress,uint256 amount,bytes32 salt,address actor,uint256 deadline)"
    );
    bytes32 private constant EIP712_DOMAIN_TYPEHASH = keccak256(
        "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
    );
    bytes32 private constant NAME_HASH = keccak256("ConfidentialDealVault");
    bytes32 private constant VERSION_HASH = keccak256("1");
    uint256 private constant SECP256K1_HALF_N =
        0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;
    bytes32 private constant JOINSPLIT_APPROVAL_TAG = keccak256("QIE-JOINSPLIT-APPROVAL-V1");
    bytes32 private constant CLAIM_APPROVAL_TAG = keccak256("QIE-CLAIM-APPROVAL-V1");

    /// @dev Live signers per leg across all of its transfers. A slot is reused once its signer's mandate is revoked,
    ///      expired, or no longer covers the leg.
    uint256 public constant MAX_LEG_SIGNERS = 16;

    uint256 private _locked = 1;

    mapping(bytes32 => Deal) private _deals;
    mapping(bytes32 => mapping(bytes32 => bool)) private _activeCommitments;
    /// @dev Leg a commitment was activated on, stored as legIndex + 1 (set at funding or as a JoinSplit output).
    ///      Never cleared, so a consumed commitment cannot be created again as an output, and a commitment can
    ///      only be spent under its own leg. Zero means never activated.
    mapping(bytes32 => mapping(bytes32 => uint256)) private _commitmentLeg;
    mapping(bytes32 => bool) private _spentNullifiers;
    mapping(bytes32 => mapping(uint8 => uint8)) private _legThresholds;
    mapping(bytes32 => mapping(address => AuthorityMandate)) private _mandates;
    /// @dev Bumped whenever a mandate is revoked, or re-granted after being revoked or expired.
    mapping(bytes32 => mapping(address => uint256)) private _mandateEpoch;
    /// @dev Approval of one exact transfer digest by one signer. Stores (mandate epoch at approval time + 1); 0 means never approved.
    mapping(bytes32 => mapping(uint8 => mapping(bytes32 => mapping(address => uint256)))) private _transferApprovalEpoch;
    /// @dev Signers listed on the leg, bounded by MAX_LEG_SIGNERS. Only a listed signer's approvals are counted.
    mapping(bytes32 => mapping(uint8 => address[])) private _legSigners;
    mapping(bytes32 => mapping(uint8 => mapping(address => bool))) private _listedLegSigner;

    modifier nonReentrant() {
        if (_locked != 1) revert ReentrancyBlocked();
        _locked = 2;
        _;
        _locked = 1;
    }

    /// @param token QUSDC settlement token (must be non-zero).
    /// @param zkVerifier_ PLONK deal-claim verifier adapter; zero disables claimWithZKProof.
    /// @param joinSplitVerifier_ JoinSplit verifier adapter; zero disables transferConfidentialNoteWithZKProof.
    constructor(address token, address zkVerifier_, address joinSplitVerifier_) {
        if (token == address(0)) revert InvalidToken();
        settlementToken = IERC20Minimal(token);
        zkVerifier = IZKVerifier(zkVerifier_);
        joinSplitVerifier = IZKVerifier(joinSplitVerifier_);
    }

    /// @notice DealId for a creator and salt: the low 253 bits of keccak256(creator, salt).
    ///         The top 3 bits are dropped so every dealId is below the BN254 scalar field and can
    ///         be used as a ZK public input. Only the creator can register this dealId.
    function computeDealId(address creator, bytes32 dealSalt) public pure returns (bytes32) {
        return bytes32(uint256(keccak256(abi.encode(creator, dealSalt))) >> 3);
    }

    /// @inheritdoc IConfidentialDealVault
    function joinSplitApprovalDigest(
        bytes32 dealId,
        uint8 legIndex,
        bytes32 inCommitment,
        bytes32 inNullifier,
        bytes32[2] calldata outCommitments,
        bytes[2] calldata encryptedNotes
    ) external pure returns (bytes32) {
        bytes32 notesHash = _notesHash(encryptedNotes);
        return _joinSplitApprovalDigest(dealId, legIndex, inCommitment, inNullifier, outCommitments, notesHash);
    }

    /// @inheritdoc IConfidentialDealVault
    function claimApprovalDigest(
        bytes32 dealId,
        uint8 legIndex,
        bytes32 commitment,
        bytes32 nullifier,
        address stealthAddress,
        uint256 amount
    ) public pure returns (bytes32) {
        return keccak256(abi.encode(CLAIM_APPROVAL_TAG, dealId, legIndex, commitment, nullifier, stealthAddress, amount));
    }

    /// @inheritdoc IConfidentialDealVault
    function createAndFundDeal(
        bytes32 dealId,
        bytes32 dealSalt,
        bytes32 dealRoot,
        uint256 totalAmount,
        uint64 expiresAt,
        bytes32[] calldata commitments,
        uint8[] calldata legThresholds
    ) external nonReentrant {
        if (dealId != computeDealId(msg.sender, dealSalt)) revert InvalidDealId();
        if (totalAmount == 0) revert InvalidAmount();
        if (dealRoot == bytes32(0)) revert InvalidDealRoot();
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
            if (legThresholds[i] == 0 || legThresholds[i] > MAX_LEG_SIGNERS) revert InvalidCommitments();
            _activeCommitments[dealId][commitment] = true;
            _commitmentLeg[dealId][commitment] = uint256(i) + 1;
            _legThresholds[dealId][i] = legThresholds[i];
        }

        uint256 balBefore = settlementToken.balanceOf(address(this));
        bool ok = settlementToken.transferFrom(msg.sender, address(this), totalAmount);
        if (!ok || settlementToken.balanceOf(address(this)) - balBefore < totalAmount) {
            revert TransferFailed();
        }

        emit DealFunded(dealId, msg.sender, dealRoot, totalAmount, legCount, expiresAt);
    }

    /// @inheritdoc IConfidentialDealVault
    function grantMandate(
        bytes32 dealId,
        address actor,
        uint256 legMask,
        uint256 maxAmount,
        uint64 expiresAt
    ) external {
        Deal storage deal = _requireActiveDeal(dealId);
        if (msg.sender != deal.originator) revert UnauthorizedOriginator();
        if (actor == address(0)) revert InvalidRecipient();
        if (maxAmount == 0) revert InvalidAmount();
        if (expiresAt <= block.timestamp || expiresAt > deal.expiresAt) revert InvalidExpiry();

        AuthorityMandate storage prev = _mandates[dealId][actor];
        uint256 previousSpent = prev.spentAmount;
        if (maxAmount < previousSpent) revert InvalidAmount();
        // A changed legMask bumps the epoch too, so approvals made under the old scope stop counting.
        if (prev.revoked || block.timestamp > prev.expiresAt || prev.legMask != legMask) {
            ++_mandateEpoch[dealId][actor];
        }
        _mandates[dealId][actor] = AuthorityMandate({
            legMask: legMask,
            maxAmount: maxAmount,
            spentAmount: previousSpent,
            expiresAt: expiresAt,
            revoked: false
        });

        emit MandateGranted(dealId, actor, legMask, maxAmount, expiresAt);
    }

    /// @inheritdoc IConfidentialDealVault
    function revokeMandate(bytes32 dealId, address actor) external {
        Deal storage deal = _requireActiveDeal(dealId);
        if (msg.sender != deal.originator) revert UnauthorizedOriginator();

        _mandates[dealId][actor].revoked = true;
        ++_mandateEpoch[dealId][actor];
        emit MandateRevoked(dealId, actor);
    }

    /// @inheritdoc IConfidentialDealVault
    function approveTransfer(bytes32 dealId, uint8 legIndex, bytes32 transferDigest) external {
        Deal storage deal = _requireActiveDeal(dealId);
        if (legIndex >= deal.legCount) revert InvalidLegIndex();
        if (transferDigest == bytes32(0)) revert InvalidTransferDigest();

        _requireValidMandate(dealId, msg.sender, legIndex, 0);

        uint256 stamp = _mandateEpoch[dealId][msg.sender] + 1;
        if (_transferApprovalEpoch[dealId][legIndex][transferDigest][msg.sender] == stamp) {
            revert DuplicateSignerApproval();
        }
        if (!_listedLegSigner[dealId][legIndex][msg.sender]) {
            _listLegSigner(dealId, legIndex, msg.sender);
        }
        _transferApprovalEpoch[dealId][legIndex][transferDigest][msg.sender] = stamp;

        uint8 newCount = uint8(_validTransferApprovalCount(dealId, legIndex, transferDigest));
        emit TransferApproved(dealId, legIndex, transferDigest, msg.sender, newCount, _legThresholds[dealId][legIndex]);
    }

    /// @inheritdoc IConfidentialDealVault
    function claimToStealth(
        bytes32 dealId,
        uint8 legIndex,
        address stealthAddress,
        uint256 amount,
        bytes32 salt
    ) external nonReentrant {
        _executeStealthClaim(dealId, legIndex, stealthAddress, amount, salt, msg.sender);
    }

    /// @inheritdoc IConfidentialDealVault
    function claimToStealthBySig(
        bytes32 dealId,
        uint8 legIndex,
        address stealthAddress,
        uint256 amount,
        bytes32 salt,
        address actor,
        uint256 deadline,
        bytes calldata signature
    ) external nonReentrant {
        if (block.timestamp > deadline) revert SignatureExpired();
        if (actor == address(0)) revert InvalidSignature();

        bytes32 structHash = keccak256(
            abi.encode(CLAIM_TYPEHASH, dealId, legIndex, stealthAddress, amount, salt, actor, deadline)
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR(), structHash));
        if (_recoverSigner(digest, signature) != actor) revert InvalidSignature();

        _executeStealthClaim(dealId, legIndex, stealthAddress, amount, salt, actor);
    }

    function DOMAIN_SEPARATOR() public view returns (bytes32) {
        return keccak256(
            abi.encode(EIP712_DOMAIN_TYPEHASH, NAME_HASH, VERSION_HASH, block.chainid, address(this))
        );
    }

    function _executeStealthClaim(
        bytes32 dealId,
        uint8 legIndex,
        address stealthAddress,
        uint256 amount,
        bytes32 salt,
        address actor
    ) internal {
        if (stealthAddress == address(0)) revert InvalidRecipient();
        if (amount == 0) revert InvalidAmount();

        bytes32 commitment = keccak256(abi.encode(dealId, legIndex, stealthAddress, amount, salt));
        bytes32 nullifier = keccak256(abi.encode(commitment, stealthAddress));
        bytes32 transferDigest = claimApprovalDigest(dealId, legIndex, commitment, nullifier, stealthAddress, amount);

        Deal storage deal = _consumeNoteAndMandate(dealId, legIndex, commitment, nullifier, amount, actor, transferDigest);

        deal.remainingBalance -= amount;
        bool ok = settlementToken.transfer(stealthAddress, amount);
        if (!ok) revert TransferFailed();

        emit ConfidentialReceiptAnchored(dealId, legIndex, nullifier, deal.dealRoot, amount);
    }

    function _recoverSigner(bytes32 digest, bytes calldata sig) internal pure returns (address) {
        if (sig.length != 65) return address(0);
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := calldataload(sig.offset)
            s := calldataload(add(sig.offset, 32))
            v := byte(0, calldataload(add(sig.offset, 64)))
        }
        if (uint256(s) > SECP256K1_HALF_N || (v != 27 && v != 28)) return address(0);
        return ecrecover(digest, v, r, s);
    }

    /// @inheritdoc IConfidentialDealVault
    function transferConfidentialNoteWithZKProof(
        bytes32 dealId,
        uint8 legIndex,
        bytes32 inCommitment,
        bytes32 inNullifier,
        bytes32[2] calldata outCommitments,
        bytes[2] calldata encryptedNotes,
        bytes calldata proof
    ) external nonReentrant {
        if (address(joinSplitVerifier) == address(0)) revert ZKVerifierNotSet();
        if (
            outCommitments[0] == bytes32(0) ||
            outCommitments[1] == bytes32(0) ||
            outCommitments[0] == outCommitments[1]
        ) {
            revert InvalidCommitments();
        }

        // Computed before the consume call. As an argument of that call, the digest's inputs would sit on
        // the stack on top of the call's own arguments, which overflows the stack in the default build.
        bytes32 notesHash = _notesHash(encryptedNotes);
        bytes32 approvalDigest = _joinSplitApprovalDigest(
            dealId,
            legIndex,
            inCommitment,
            inNullifier,
            outCommitments,
            notesHash
        );

        bytes32[] memory publicInputs = new bytes32[](7);
        publicInputs[0] = dealId;
        publicInputs[1] = bytes32(uint256(legIndex));
        publicInputs[2] = inCommitment;
        publicInputs[3] = inNullifier;
        publicInputs[4] = outCommitments[0];
        publicInputs[5] = outCommitments[1];
        publicInputs[6] = notesHash;

        if (!joinSplitVerifier.verifyProof(proof, publicInputs)) revert InvalidZKProof();

        _consumeNoteAndMandate(dealId, legIndex, inCommitment, inNullifier, 0, msg.sender, approvalDigest);

        for (uint256 i = 0; i < 2; ++i) {
            bytes32 outC = outCommitments[i];
            if (_commitmentLeg[dealId][outC] != 0) revert InvalidCommitments();
            _activeCommitments[dealId][outC] = true;
            _commitmentLeg[dealId][outC] = uint256(legIndex) + 1;
            emit EncryptedNoteCreated(dealId, legIndex, outC, encryptedNotes[i]);
        }
    }

    /// @inheritdoc IConfidentialDealVault
    function claimWithZKProof(
        bytes32 dealId,
        uint8 legIndex,
        bytes32 commitment,
        bytes32 nullifier,
        address stealthAddress,
        uint256 amount,
        bytes calldata proof,
        bytes32[] calldata publicInputs
    ) external nonReentrant {
        if (address(zkVerifier) == address(0)) revert ZKVerifierNotSet();
        if (stealthAddress == address(0)) revert InvalidRecipient();
        if (amount == 0) revert InvalidAmount();
        if (
            publicInputs.length < 6 ||
            publicInputs[0] != dealId ||
            publicInputs[1] != commitment ||
            publicInputs[2] != nullifier ||
            publicInputs[3] != bytes32(amount) ||
            publicInputs[4] != bytes32(uint256(legIndex)) ||
            publicInputs[5] != bytes32(uint256(uint160(stealthAddress)))
        ) {
            revert InvalidZKProof();
        }
        if (!zkVerifier.verifyProof(proof, publicInputs)) revert InvalidZKProof();

        bytes32 transferDigest = claimApprovalDigest(dealId, legIndex, commitment, nullifier, stealthAddress, amount);
        Deal storage deal = _consumeNoteAndMandate(dealId, legIndex, commitment, nullifier, amount, msg.sender, transferDigest);

        deal.remainingBalance -= amount;
        bool ok = settlementToken.transfer(stealthAddress, amount);
        if (!ok) revert TransferFailed();

        emit ConfidentialReceiptAnchored(dealId, legIndex, nullifier, deal.dealRoot, amount);
    }

    /// @inheritdoc IConfidentialDealVault
    function refundExpiredDeal(bytes32 dealId) external nonReentrant {
        Deal storage deal = _requireActiveDeal(dealId);
        if (msg.sender != deal.originator) revert UnauthorizedOriginator();
        if (block.timestamp <= deal.expiresAt) revert DealNotExpired();
        uint256 refundAmount = deal.remainingBalance;
        if (refundAmount == 0) revert InvalidAmount();

        deal.cancelled = true;
        deal.remainingBalance = 0;

        bool ok = settlementToken.transfer(deal.originator, refundAmount);
        if (!ok) revert TransferFailed();

        emit DealRefunded(dealId, deal.originator, refundAmount);
    }

    /// @dev Binds both encrypted notes to the JoinSplit proof. The low 3 bits are dropped, so the
    ///      value is always below 2^253, which is below the BN254 scalar field.
    function _notesHash(bytes[2] calldata encryptedNotes) internal pure returns (bytes32) {
        return bytes32(uint256(keccak256(abi.encode(encryptedNotes[0], encryptedNotes[1]))) >> 3);
    }

    function _joinSplitApprovalDigest(
        bytes32 dealId,
        uint8 legIndex,
        bytes32 inCommitment,
        bytes32 inNullifier,
        bytes32[2] calldata outCommitments,
        bytes32 notesHash
    ) internal pure returns (bytes32) {
        return keccak256(
            abi.encode(
                JOINSPLIT_APPROVAL_TAG,
                dealId,
                legIndex,
                inCommitment,
                inNullifier,
                outCommitments[0],
                outCommitments[1],
                notesHash
            )
        );
    }

    function _requireActiveDeal(bytes32 dealId) internal view returns (Deal storage deal) {
        deal = _deals[dealId];
        if (deal.originator == address(0)) revert DealNotFound();
        if (deal.cancelled) revert DealCancelled();
    }

    function _requireValidMandate(
        bytes32 dealId,
        address actor,
        uint8 legIndex,
        uint256 spendAmount
    ) internal view returns (AuthorityMandate storage mandate) {
        mandate = _mandates[dealId][actor];
        if (mandate.maxAmount == 0) revert UnauthorizedMandate();
        if (mandate.revoked) revert MandateRevokedError();
        if (block.timestamp > mandate.expiresAt) revert MandateExpired();
        if ((mandate.legMask & (1 << legIndex)) == 0) revert UnauthorizedMandate();
        if (mandate.spentAmount + spendAmount > mandate.maxAmount) revert ExceedsMandateCap();
    }

    function _consumeNoteAndMandate(
        bytes32 dealId,
        uint8 legIndex,
        bytes32 commitment,
        bytes32 nullifier,
        uint256 spendAmount,
        address actor,
        bytes32 transferDigest
    ) internal returns (Deal storage deal) {
        deal = _requireActiveDeal(dealId);
        if (legIndex >= deal.legCount) revert InvalidLegIndex();

        if (_spentNullifiers[nullifier]) revert NullifierAlreadySpent();
        if (!_activeCommitments[dealId][commitment]) revert CommitmentNotActive();
        if (_commitmentLeg[dealId][commitment] != uint256(legIndex) + 1) revert CommitmentLegMismatch();
        if (deal.remainingBalance < spendAmount) revert InvalidAmount();

        AuthorityMandate storage mandate = _requireValidMandate(
            dealId,
            actor,
            legIndex,
            spendAmount
        );

        if (_validTransferApprovalCount(dealId, legIndex, transferDigest) < _legThresholds[dealId][legIndex]) {
            revert InsufficientApprovals();
        }

        mandate.spentAmount += spendAmount;
        _spentNullifiers[nullifier] = true;
        _activeCommitments[dealId][commitment] = false;

        emit NoteSpent(dealId, legIndex, nullifier);
    }

    /// @dev Counts signers whose approval of this exact transfer digest is still backed by their current
    ///      mandate. An approval counts only if it was made in the signer's current mandate epoch, and the
    ///      mandate is not revoked, has a non-zero cap, has not expired, and covers legIndex. Never reverts.
    function _validTransferApprovalCount(
        bytes32 dealId,
        uint8 legIndex,
        bytes32 transferDigest
    ) internal view returns (uint256 count) {
        address[] storage signers = _legSigners[dealId][legIndex];
        uint256 len = signers.length;
        for (uint256 i = 0; i < len; ++i) {
            address signer = signers[i];
            if (_transferApprovalEpoch[dealId][legIndex][transferDigest][signer] != _mandateEpoch[dealId][signer] + 1) {
                continue;
            }
            if (!_mandateCountsForLeg(_mandates[dealId][signer], legIndex)) continue;
            ++count;
        }
    }

    /// @dev Index of a listed signer whose mandate no longer counts for legIndex, or type(uint256).max when every
    ///      listed signer is live.
    function _idleSignerSlot(bytes32 dealId, uint8 legIndex) internal view returns (uint256) {
        address[] storage signers = _legSigners[dealId][legIndex];
        uint256 len = signers.length;
        for (uint256 i = 0; i < len; ++i) {
            if (!_mandateCountsForLeg(_mandates[dealId][signers[i]], legIndex)) return i;
        }
        return type(uint256).max;
    }

    /// @dev True when the mandate is not revoked, has a non-zero cap, has not expired, and covers legIndex.
    function _mandateCountsForLeg(AuthorityMandate storage m, uint8 legIndex) internal view returns (bool) {
        return !m.revoked && m.maxAmount != 0 && block.timestamp <= m.expiresAt && (m.legMask & (1 << legIndex)) != 0;
    }

    /// @dev Lists a signer on a leg. A full leg gives the signer the slot of a listed signer whose mandate no longer
    ///      counts for the leg. The replaced signer's earlier approvals cannot count again: revoking, expiring, or
    ///      changing the scope bumps its epoch, and granting again bumps it too.
    function _listLegSigner(bytes32 dealId, uint8 legIndex, address signer) internal {
        address[] storage signers = _legSigners[dealId][legIndex];
        if (signers.length < MAX_LEG_SIGNERS) {
            signers.push(signer);
        } else {
            uint256 slot = _idleSignerSlot(dealId, legIndex);
            if (slot == type(uint256).max) revert TooManyLegSigners();
            _listedLegSigner[dealId][legIndex][signers[slot]] = false;
            signers[slot] = signer;
        }
        _listedLegSigner[dealId][legIndex][signer] = true;
    }


    /// @inheritdoc IConfidentialDealVault
    function getDeal(bytes32 dealId) external view returns (Deal memory) {
        return _deals[dealId];
    }

    /// @inheritdoc IConfidentialDealVault
    function getMandate(bytes32 dealId, address actor) external view returns (AuthorityMandate memory) {
        return _mandates[dealId][actor];
    }

    /// @inheritdoc IConfidentialDealVault
    function isCommitmentActive(bytes32 dealId, bytes32 commitment) external view returns (bool) {
        return _activeCommitments[dealId][commitment];
    }

    /// @inheritdoc IConfidentialDealVault
    function isNullifierSpent(bytes32 nullifier) external view returns (bool) {
        return _spentNullifiers[nullifier];
    }

    /// @inheritdoc IConfidentialDealVault
    function getLegThreshold(bytes32 dealId, uint8 legIndex) external view returns (uint8) {
        return _legThresholds[dealId][legIndex];
    }

    /// @inheritdoc IConfidentialDealVault
    function getTransferApprovalCount(bytes32 dealId, uint8 legIndex, bytes32 transferDigest) external view returns (uint8) {
        return uint8(_validTransferApprovalCount(dealId, legIndex, transferDigest));
    }
}
