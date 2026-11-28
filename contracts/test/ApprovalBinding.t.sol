// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MockQUSDC} from "../src/mocks/MockQUSDC.sol";
import {MockZKVerifier} from "../src/mocks/MockZKVerifier.sol";
import {ConfidentialDealVault} from "../src/ConfidentialDealVault.sol";
import {IConfidentialDealVault} from "../src/interfaces/IConfidentialDealVault.sol";

/// @notice Each approval signs one exact transfer. The verifier is a mock that accepts any proof,
///         so these tests isolate the approval logic from proof generation.
contract ApprovalBindingTest is Test {
    MockQUSDC internal qusdc;
    MockZKVerifier internal zk;
    ConfidentialDealVault internal vault;

    address internal originator = makeAddr("originator");
    address internal spender = makeAddr("spender");
    address internal s1 = makeAddr("s1");
    address internal s2 = makeAddr("s2");
    address internal s3 = makeAddr("s3");
    address internal stealthA = makeAddr("stealthA");
    address internal stealthB = makeAddr("stealthB");

    bytes32 internal constant SALT = keccak256("APPROVAL-BINDING-SALT");
    bytes32 internal constant IN_C = keccak256("in-commitment");
    bytes32 internal constant IN_N = keccak256("in-nullifier");
    bytes32 internal constant CLAIM_C = keccak256("claim-commitment");
    bytes32 internal constant CLAIM_N = keccak256("claim-nullifier");
    bytes32 internal constant OUT_A0 = keccak256("out-a0");
    bytes32 internal constant OUT_A1 = keccak256("out-a1");
    bytes32 internal constant OUT_B0 = keccak256("out-b0");
    bytes32 internal constant OUT_B1 = keccak256("out-b1");
    uint256 internal constant AMOUNT = 1_000 * 1e6;

    bytes32 internal dealId;
    uint64 internal expiresAt;

    function setUp() public {
        qusdc = new MockQUSDC();
        zk = new MockZKVerifier();
        zk.setValid(true);
        vault = new ConfidentialDealVault(address(qusdc), address(zk), address(zk));
        qusdc.mint(originator, 10 * AMOUNT);
        dealId = vault.computeDealId(originator, SALT);
        expiresAt = uint64(block.timestamp + 7 days);
    }

    /// Leg 0 holds the JoinSplit input, leg 1 holds a claimable commitment. Both need 2 approvals.
    function _createDeal() internal {
        bytes32[] memory commitments = new bytes32[](2);
        commitments[0] = IN_C;
        commitments[1] = CLAIM_C;
        uint8[] memory thresholds = new uint8[](2);
        thresholds[0] = 2;
        thresholds[1] = 2;

        vm.startPrank(originator);
        qusdc.approve(address(vault), 2 * AMOUNT);
        vault.createAndFundDeal(dealId, SALT, keccak256("root"), 2 * AMOUNT, expiresAt, commitments, thresholds);
        vault.grantMandate(dealId, spender, 3, 10 * AMOUNT, expiresAt);
        vault.grantMandate(dealId, s1, 3, 10 * AMOUNT, expiresAt);
        vault.grantMandate(dealId, s2, 3, 10 * AMOUNT, expiresAt);
        vault.grantMandate(dealId, s3, 3, 10 * AMOUNT, expiresAt);
        vm.stopPrank();
    }

    function _notes(bytes memory a, bytes memory b) internal pure returns (bytes[2] memory n) {
        n[0] = a;
        n[1] = b;
    }

    function _outs(bytes32 a, bytes32 b) internal pure returns (bytes32[2] memory o) {
        o[0] = a;
        o[1] = b;
    }

    function _joinSplitDigest(bytes32[2] memory outs, bytes[2] memory notes) internal view returns (bytes32) {
        return vault.joinSplitApprovalDigest(dealId, 0, IN_C, IN_N, outs, notes);
    }

    function _claimDigest(address stealth, uint256 amount) internal view returns (bytes32) {
        return vault.claimApprovalDigest(dealId, 1, CLAIM_C, CLAIM_N, stealth, amount);
    }

    function _approve(address signer, uint8 legIndex, bytes32 digest) internal {
        vm.prank(signer);
        vault.approveTransfer(dealId, legIndex, digest);
    }

    function _spendJoinSplit(bytes32[2] memory outs, bytes[2] memory notes) internal {
        vm.prank(spender);
        vault.transferConfidentialNoteWithZKProof(dealId, 0, IN_C, IN_N, outs, notes, hex"00");
    }

    function _claimPublicInputs(address stealth, uint256 amount) internal view returns (bytes32[] memory p) {
        p = new bytes32[](6);
        p[0] = dealId;
        p[1] = CLAIM_C;
        p[2] = CLAIM_N;
        p[3] = bytes32(amount);
        p[4] = bytes32(uint256(1));
        p[5] = bytes32(uint256(uint160(stealth)));
    }

    function test_ApproveTransfer_CountsOnlyTheExactDigestAndLeg() public {
        _createDeal();
        bytes32 d1 = keccak256("transfer-1");
        bytes32 d2 = keccak256("transfer-2");

        _approve(s1, 0, d1);

        assertEq(vault.getTransferApprovalCount(dealId, 0, d1), 1);
        assertEq(vault.getTransferApprovalCount(dealId, 0, d2), 0);
        assertEq(vault.getTransferApprovalCount(dealId, 1, d1), 0);
    }

    function test_JoinSplit_ApprovalForOneOutputSetDoesNotAuthorizeAnother() public {
        _createDeal();
        bytes32[2] memory outsA = _outs(OUT_A0, OUT_A1);
        bytes[2] memory notesA = _notes("enc-a0", "enc-a1");
        bytes32 dA = _joinSplitDigest(outsA, notesA);
        _approve(s1, 0, dA);
        _approve(s2, 0, dA);

        bytes32[2] memory outsB = _outs(OUT_B0, OUT_B1);
        bytes[2] memory notesB = _notes("enc-b0", "enc-b1");
        vm.expectRevert(IConfidentialDealVault.InsufficientApprovals.selector);
        _spendJoinSplit(outsB, notesB);

        _spendJoinSplit(outsA, notesA);
        assertTrue(vault.isNullifierSpent(IN_N));
        assertTrue(vault.isCommitmentActive(dealId, OUT_A0));
        assertFalse(vault.isCommitmentActive(dealId, OUT_B0));
    }

    function test_JoinSplit_ApprovalIsBoundToEncryptedNotes() public {
        _createDeal();
        bytes32[2] memory outs = _outs(OUT_A0, OUT_A1);
        bytes32 dA = _joinSplitDigest(outs, _notes("enc-a0", "enc-a1"));
        _approve(s1, 0, dA);
        _approve(s2, 0, dA);

        // Same outputs, swapped ciphertext: the recipient would get a note they cannot open.
        vm.expectRevert(IConfidentialDealVault.InsufficientApprovals.selector);
        _spendJoinSplit(outs, _notes("enc-x0", "enc-a1"));
    }

    function test_ClaimWithZKProof_ApprovalIsBoundToRecipientAndAmount() public {
        _createDeal();
        bytes32 dA = _claimDigest(stealthA, AMOUNT);
        _approve(s1, 1, dA);
        _approve(s2, 1, dA);

        // Same commitment, different destination: must not ride on the approval for stealthA.
        bytes32[] memory pubB = _claimPublicInputs(stealthB, AMOUNT);
        vm.prank(spender);
        vm.expectRevert(IConfidentialDealVault.InsufficientApprovals.selector);
        vault.claimWithZKProof(dealId, 1, CLAIM_C, CLAIM_N, stealthB, AMOUNT, hex"00", pubB);

        bytes32[] memory pubA = _claimPublicInputs(stealthA, AMOUNT);
        vm.prank(spender);
        vault.claimWithZKProof(dealId, 1, CLAIM_C, CLAIM_N, stealthA, AMOUNT, hex"00", pubA);
        assertEq(qusdc.balanceOf(stealthA), AMOUNT);
        assertEq(qusdc.balanceOf(stealthB), 0);
    }

    function test_RevokedSignerApprovalStopsCountingForEveryTransfer() public {
        _createDeal();
        bytes32[2] memory outs = _outs(OUT_A0, OUT_A1);
        bytes[2] memory notes = _notes("enc-a0", "enc-a1");
        bytes32 dA = _joinSplitDigest(outs, notes);
        _approve(s1, 0, dA);
        _approve(s2, 0, dA);

        vm.prank(originator);
        vault.revokeMandate(dealId, s2);
        assertEq(vault.getTransferApprovalCount(dealId, 0, dA), 1);

        vm.expectRevert(IConfidentialDealVault.InsufficientApprovals.selector);
        _spendJoinSplit(outs, notes);
    }

    function test_RegrantDoesNotRevivePerTransferApproval() public {
        _createDeal();
        bytes32[2] memory outs = _outs(OUT_A0, OUT_A1);
        bytes[2] memory notes = _notes("enc-a0", "enc-a1");
        bytes32 dA = _joinSplitDigest(outs, notes);
        _approve(s1, 0, dA);
        _approve(s2, 0, dA);

        vm.prank(originator);
        vault.revokeMandate(dealId, s2);
        vm.prank(originator);
        vault.grantMandate(dealId, s2, 3, 10 * AMOUNT, expiresAt);
        assertEq(vault.getTransferApprovalCount(dealId, 0, dA), 1);

        vm.expectRevert(IConfidentialDealVault.InsufficientApprovals.selector);
        _spendJoinSplit(outs, notes);

        _approve(s2, 0, dA);
        assertEq(vault.getTransferApprovalCount(dealId, 0, dA), 2);
        _spendJoinSplit(outs, notes);
        assertTrue(vault.isNullifierSpent(IN_N));
    }

    function test_SameSignerApprovesSeveralTransfersButOnlyOncePerTransfer() public {
        _createDeal();
        bytes32 d1 = keccak256("transfer-1");
        bytes32 d2 = keccak256("transfer-2");
        _approve(s1, 0, d1);
        _approve(s1, 0, d2);
        assertEq(vault.getTransferApprovalCount(dealId, 0, d1), 1);
        assertEq(vault.getTransferApprovalCount(dealId, 0, d2), 1);

        vm.prank(s1);
        vm.expectRevert(IConfidentialDealVault.DuplicateSignerApproval.selector);
        vault.approveTransfer(dealId, 0, d1);
    }

    function test_LegSignerCap_CountsDistinctSignersAcrossTransfers() public {
        _createDeal();
        bytes32 d1 = keccak256("transfer-1");
        bytes32 d2 = keccak256("transfer-2");
        for (uint256 i = 0; i < 16; ++i) {
            address signer = makeAddr(string.concat("cap-signer-", vm.toString(i)));
            vm.prank(originator);
            vault.grantMandate(dealId, signer, 1, 10 * AMOUNT, expiresAt);
            _approve(signer, 0, d1);
        }

        address extra = makeAddr("cap-extra");
        vm.prank(originator);
        vault.grantMandate(dealId, extra, 3, 10 * AMOUNT, expiresAt);

        vm.prank(extra);
        vm.expectRevert(IConfidentialDealVault.TooManyLegSigners.selector);
        vault.approveTransfer(dealId, 0, d2);

        // The cap is per leg, so the same signer can still approve on leg 1.
        _approve(extra, 1, d2);
        assertEq(vault.getTransferApprovalCount(dealId, 1, d2), 1);
    }

    function test_ApproveTransfer_EmitsTransferApproved() public {
        _createDeal();
        bytes32 d = keccak256("transfer-event");
        vm.expectEmit(true, true, true, true);
        emit IConfidentialDealVault.TransferApproved(dealId, 0, d, s1, 1, 2);
        _approve(s1, 0, d);
    }

    function test_ApproveTransfer_RejectsZeroDigest() public {
        _createDeal();
        vm.prank(s1);
        vm.expectRevert(IConfidentialDealVault.InvalidTransferDigest.selector);
        vault.approveTransfer(dealId, 0, bytes32(0));
    }

    function test_ApproveTransfer_RequiresMandateForTheLeg() public {
        _createDeal();
        address outsider = makeAddr("outsider");
        vm.prank(outsider);
        vm.expectRevert(IConfidentialDealVault.UnauthorizedMandate.selector);
        vault.approveTransfer(dealId, 0, keccak256("transfer-x"));
    }

    function test_Digests_MatchTheDocumentedFormulas() public view {
        bytes[2] memory notes = _notes("enc-a0", "enc-a1");
        uint256 notesHash = uint256(keccak256(abi.encode(notes[0], notes[1]))) >> 3;
        bytes32 expectedJoinSplit = keccak256(
            abi.encode(
                keccak256("QIE-JOINSPLIT-APPROVAL-V1"), dealId, uint8(0), IN_C, IN_N, OUT_A0, OUT_A1, bytes32(notesHash)
            )
        );
        assertEq(
            vault.joinSplitApprovalDigest(dealId, 0, IN_C, IN_N, _outs(OUT_A0, OUT_A1), notes),
            expectedJoinSplit
        );

        bytes32 expectedClaim = keccak256(
            abi.encode(keccak256("QIE-CLAIM-APPROVAL-V1"), dealId, uint8(1), CLAIM_C, CLAIM_N, stealthA, AMOUNT)
        );
        assertEq(vault.claimApprovalDigest(dealId, 1, CLAIM_C, CLAIM_N, stealthA, AMOUNT), expectedClaim);
    }
}
