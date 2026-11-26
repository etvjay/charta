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
///         authority & M-of-N approvals, and settles 6-decimal QUSDC confidentially.
contract ConfidentialDealVault is IConfidentialDealVault {
    IERC20Minimal public immutable settlementToken;
    address public immutable admin;
    IZKVerifier public zkVerifier;
    IZKVerifier public joinSplitVerifier;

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

    uint256 private _locked = 1;

    mapping(bytes32 => Deal) private _deals;
    mapping(bytes32 => mapping(bytes32 => bool)) private _activeCommitments;
    mapping(bytes32 => bool) private _spentNullifiers;
    mapping(bytes32 => mapping(uint8 => uint8)) private _legThresholds;
    mapping(bytes32 => mapping(uint8 => uint8)) private _legApprovalCounts;
    mapping(bytes32 => mapping(uint8 => mapping(address => bool))) private _legSignerApproved;
    mapping(bytes32 => mapping(address => AuthorityMandate)) private _mandates;

    modifier nonReentrant() {
        if (_locked != 1) revert ReentrancyBlocked();
        _locked = 2;
        _;
        _locked = 1;
    }

    constructor(address token) {
        if (token == address(0)) revert InvalidToken();
        settlementToken = IERC20Minimal(token);
        admin = msg.sender;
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
            if (legThresholds[i] == 0) revert InvalidCommitments();
            _activeCommitments[dealId][commitment] = true;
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

        uint256 previousSpent = _mandates[dealId][actor].spentAmount;
        if (maxAmount < previousSpent) revert InvalidAmount();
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
        emit MandateRevoked(dealId, actor);
    }

    /// @inheritdoc IConfidentialDealVault
    function approveLeg(bytes32 dealId, uint8 legIndex) external {
        Deal storage deal = _requireActiveDeal(dealId);
        if (legIndex >= deal.legCount) revert InvalidLegIndex();

        _requireValidMandate(dealId, msg.sender, legIndex, 0);

        if (_legSignerApproved[dealId][legIndex][msg.sender]) {
            revert DuplicateSignerApproval();
        }
        _legSignerApproved[dealId][legIndex][msg.sender] = true;
        uint8 newCount = ++_legApprovalCounts[dealId][legIndex];

        emit LegApproved(dealId, legIndex, msg.sender, newCount, _legThresholds[dealId][legIndex]);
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

        Deal storage deal = _consumeNoteAndMandate(dealId, legIndex, commitment, nullifier, amount, actor);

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
    function transferConfidentialNote(
        bytes32 dealId,
        uint8 legIndex,
        address currentRecipient,
        uint256 inputAmount,
        bytes32 inputSalt,
        address[] calldata outputRecipients,
        uint256[] calldata outputAmounts,
        bytes32[] calldata outputSalts
    ) external nonReentrant {
        if (currentRecipient == address(0)) revert InvalidRecipient();
        if (inputAmount == 0) revert InvalidAmount();
        if (
            outputRecipients.length == 0 ||
            outputRecipients.length != outputAmounts.length ||
            outputRecipients.length != outputSalts.length
        ) {
            revert InvalidCommitments();
        }

        {
            uint256 outSum = 0;
            for (uint256 i = 0; i < outputAmounts.length; ++i) {
                if (outputRecipients[i] == address(0)) revert InvalidRecipient();
                if (outputAmounts[i] == 0) revert InvalidCommitments();
                outSum += outputAmounts[i];
            }
            if (outSum != inputAmount) revert InvalidAmount();
        }

        {
            bytes32 inCommitment = keccak256(
                abi.encode(dealId, legIndex, currentRecipient, inputAmount, inputSalt)
            );
            bytes32 nullifier = keccak256(abi.encode(inCommitment, currentRecipient));
            _consumeNoteAndMandate(dealId, legIndex, inCommitment, nullifier, 0, msg.sender);
        }

        for (uint256 i = 0; i < outputRecipients.length; ++i) {
            bytes32 outCommitment = keccak256(
                abi.encode(dealId, legIndex, outputRecipients[i], outputAmounts[i], outputSalts[i])
            );
            if (_activeCommitments[dealId][outCommitment]) revert InvalidCommitments();
            _activeCommitments[dealId][outCommitment] = true;
            emit ConfidentialNoteCreated(dealId, legIndex, outCommitment);
        }
    }

    /// @inheritdoc IConfidentialDealVault
    function setZKVerifier(address verifier) external {
        if (msg.sender != admin) revert UnauthorizedOriginator();
        zkVerifier = IZKVerifier(verifier);
    }

    /// @inheritdoc IConfidentialDealVault
    function setJoinSplitVerifier(address verifier) external {
        if (msg.sender != admin) revert UnauthorizedOriginator();
        joinSplitVerifier = IZKVerifier(verifier);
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

        bytes32[] memory publicInputs = new bytes32[](6);
        publicInputs[0] = dealId;
        publicInputs[1] = bytes32(uint256(legIndex));
        publicInputs[2] = inCommitment;
        publicInputs[3] = inNullifier;
        publicInputs[4] = outCommitments[0];
        publicInputs[5] = outCommitments[1];

        if (!joinSplitVerifier.verifyProof(proof, publicInputs)) revert InvalidZKProof();

        _consumeNoteAndMandate(dealId, legIndex, inCommitment, inNullifier, 0, msg.sender);

        for (uint256 i = 0; i < 2; ++i) {
            bytes32 outC = outCommitments[i];
            if (_activeCommitments[dealId][outC]) revert InvalidCommitments();
            _activeCommitments[dealId][outC] = true;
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

        Deal storage deal = _consumeNoteAndMandate(dealId, legIndex, commitment, nullifier, amount, msg.sender);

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
        address actor
    ) internal returns (Deal storage deal) {
        deal = _requireActiveDeal(dealId);
        if (legIndex >= deal.legCount) revert InvalidLegIndex();
        if (_legApprovalCounts[dealId][legIndex] < _legThresholds[dealId][legIndex]) {
            revert InsufficientApprovals();
        }

        if (_spentNullifiers[nullifier]) revert NullifierAlreadySpent();
        if (!_activeCommitments[dealId][commitment]) revert CommitmentNotActive();
        if (deal.remainingBalance < spendAmount) revert InvalidAmount();

        AuthorityMandate storage mandate = _requireValidMandate(
            dealId,
            actor,
            legIndex,
            spendAmount
        );

        mandate.spentAmount += spendAmount;
        _spentNullifiers[nullifier] = true;
        _activeCommitments[dealId][commitment] = false;

        emit NoteSpent(dealId, legIndex, commitment, nullifier);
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
    function getLegApprovalCount(bytes32 dealId, uint8 legIndex) external view returns (uint8) {
        return _legApprovalCounts[dealId][legIndex];
    }
}
