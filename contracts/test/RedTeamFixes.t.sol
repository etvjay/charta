// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MockQUSDC} from "../src/mocks/MockQUSDC.sol";
import {MockZKVerifier} from "../src/mocks/MockZKVerifier.sol";
import {ConfidentialDealVault} from "../src/ConfidentialDealVault.sol";
import {IConfidentialDealVault} from "../src/interfaces/IConfidentialDealVault.sol";

/// @notice Regression tests for red-team findings K-1 (spent commitments reactivated), K-2 (mandate
///         narrowing must invalidate approvals), and K-3 (leg thresholds above the signer cap).
///         The verifier is a mock that accepts any proof.
contract RedTeamFixesTest is Test {
    MockQUSDC internal qusdc;
    MockZKVerifier internal zk;
    ConfidentialDealVault internal vault;

    address internal originator = makeAddr("originator");
    address internal spender = makeAddr("spender");
    address internal s1 = makeAddr("s1");
    address internal stealthA = makeAddr("stealthA");

    bytes32 internal constant SALT = keccak256("RED-TEAM-FIXES-SALT");
    bytes32 internal constant IN_C = keccak256("rt-in-commitment");
    bytes32 internal constant IN_N = keccak256("rt-in-nullifier");
    bytes32 internal constant CLAIM_C = keccak256("rt-claim-commitment");
    bytes32 internal constant CLAIM_N = keccak256("rt-claim-nullifier");
    bytes32 internal constant OUT_A0 = keccak256("rt-out-a0");
    bytes32 internal constant OUT_A1 = keccak256("rt-out-a1");
    bytes32 internal constant OUT_B0 = keccak256("rt-out-b0");
    bytes32 internal constant OUT_B1 = keccak256("rt-out-b1");
    bytes32 internal constant NULL_2 = keccak256("rt-nullifier-2");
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

    /// Leg 0 holds IN_C (threshold 1), leg 1 holds CLAIM_C (threshold 1). Spender and s1 hold mandates on both legs.
    function _createDeal() internal {
        bytes32[] memory commitments = new bytes32[](2);
        commitments[0] = IN_C;
        commitments[1] = CLAIM_C;
        uint8[] memory thresholds = new uint8[](2);
        thresholds[0] = 1;
        thresholds[1] = 1;

        vm.startPrank(originator);
        qusdc.approve(address(vault), 2 * AMOUNT);
        vault.createAndFundDeal(dealId, SALT, keccak256("root"), 2 * AMOUNT, expiresAt, commitments, thresholds);
        vault.grantMandate(dealId, spender, 3, 10 * AMOUNT, expiresAt);
        vault.grantMandate(dealId, s1, 3, 10 * AMOUNT, expiresAt);
        vm.stopPrank();
    }

    function _notes() internal pure returns (bytes[2] memory n) {
        n[0] = "enc-0";
        n[1] = "enc-1";
    }

    function _outs(bytes32 a, bytes32 b) internal pure returns (bytes32[2] memory o) {
        o[0] = a;
        o[1] = b;
    }

    /// s1 approves the JoinSplit digest on leg 0.
    function _approveJS(bytes32 inC, bytes32 inN, bytes32 o0, bytes32 o1) internal {
        bytes32 d = vault.joinSplitApprovalDigest(dealId, 0, inC, inN, _outs(o0, o1), _notes());
        vm.prank(s1);
        vault.approveTransfer(dealId, 0, d);
    }

    function _spendJS(address actor, bytes32 inC, bytes32 inN, bytes32 o0, bytes32 o1) internal {
        vm.prank(actor);
        vault.transferConfidentialNoteWithZKProof(dealId, 0, inC, inN, _outs(o0, o1), _notes(), hex"00");
    }

    function _claimInputs(address stealth, uint256 amount) internal view returns (bytes32[] memory p) {
        p = new bytes32[](6);
        p[0] = dealId;
        p[1] = CLAIM_C;
        p[2] = CLAIM_N;
        p[3] = bytes32(amount);
        p[4] = bytes32(uint256(1));
        p[5] = bytes32(uint256(uint160(stealth)));
    }

    // ---------------------------------------------------------------- K-1: spent commitments stay spent

    function test_K1_SpentInputCannotBeRecreatedAsOutput() public {
        _createDeal();
        _approveJS(IN_C, IN_N, OUT_A0, OUT_A1);
        _spendJS(spender, IN_C, IN_N, OUT_A0, OUT_A1);
        assertFalse(vault.isCommitmentActive(dealId, IN_C));

        // Spend OUT_A0 again and try to re-create the already spent IN_C as an output.
        _approveJS(OUT_A0, NULL_2, IN_C, OUT_B1);
        vm.expectRevert(IConfidentialDealVault.InvalidCommitments.selector);
        _spendJS(spender, OUT_A0, NULL_2, IN_C, OUT_B1);
    }

    function test_K1_OutputEqualToOwnInputReverts() public {
        _createDeal();
        _approveJS(IN_C, IN_N, IN_C, OUT_B1);
        vm.expectRevert(IConfidentialDealVault.InvalidCommitments.selector);
        _spendJS(spender, IN_C, IN_N, IN_C, OUT_B1);

        // The revert rolls back the spend: the input is still live and unspent.
        assertTrue(vault.isCommitmentActive(dealId, IN_C));
        assertFalse(vault.isNullifierSpent(IN_N));
    }

    function test_K1_ClaimedCommitmentCannotBeRecreatedAsOutput() public {
        _createDeal();
        bytes32 cd = vault.claimApprovalDigest(dealId, 1, CLAIM_C, CLAIM_N, stealthA, AMOUNT);
        vm.prank(s1);
        vault.approveTransfer(dealId, 1, cd);
        bytes32[] memory p = _claimInputs(stealthA, AMOUNT);
        vm.prank(spender);
        vault.claimWithZKProof(dealId, 1, CLAIM_C, CLAIM_N, stealthA, AMOUNT, hex"00", p);
        assertFalse(vault.isCommitmentActive(dealId, CLAIM_C));

        _approveJS(IN_C, IN_N, CLAIM_C, OUT_B1);
        vm.expectRevert(IConfidentialDealVault.InvalidCommitments.selector);
        _spendJS(spender, IN_C, IN_N, CLAIM_C, OUT_B1);
    }

    function test_K1_FreshOutputsStillSpendable() public {
        _createDeal();
        _approveJS(IN_C, IN_N, OUT_A0, OUT_A1);
        _spendJS(spender, IN_C, IN_N, OUT_A0, OUT_A1);
        assertTrue(vault.isCommitmentActive(dealId, OUT_A0));
        assertTrue(vault.isCommitmentActive(dealId, OUT_A1));

        _approveJS(OUT_A0, NULL_2, OUT_B0, OUT_B1);
        _spendJS(spender, OUT_A0, NULL_2, OUT_B0, OUT_B1);
        assertTrue(vault.isNullifierSpent(NULL_2));
        assertFalse(vault.isCommitmentActive(dealId, OUT_A0));
        assertTrue(vault.isCommitmentActive(dealId, OUT_B0));
        assertTrue(vault.isCommitmentActive(dealId, OUT_B1));
    }

    // ---------------------------------------------------------------- K-2: narrowing a mandate invalidates approvals

    function test_K2_NarrowThenWidenLeg_DropsEarlierApproval() public {
        _createDeal();
        bytes32 d = vault.claimApprovalDigest(dealId, 1, CLAIM_C, CLAIM_N, stealthA, AMOUNT);
        vm.prank(s1);
        vault.approveTransfer(dealId, 1, d);
        assertEq(vault.getTransferApprovalCount(dealId, 1, d), 1);

        vm.prank(originator);
        vault.grantMandate(dealId, s1, 1, 10 * AMOUNT, expiresAt); // narrow to leg 0 only
        assertEq(vault.getTransferApprovalCount(dealId, 1, d), 0);

        vm.prank(originator);
        vault.grantMandate(dealId, s1, 3, 10 * AMOUNT, expiresAt); // widen back to legs 0 and 1
        assertEq(vault.getTransferApprovalCount(dealId, 1, d), 0);

        // The earlier approval is gone, so a fresh approval is accepted and counts once.
        vm.prank(s1);
        vault.approveTransfer(dealId, 1, d);
        assertEq(vault.getTransferApprovalCount(dealId, 1, d), 1);
    }

    function test_K2_SameMaskRegrantKeepsApproval() public {
        _createDeal();
        bytes32 d = vault.claimApprovalDigest(dealId, 1, CLAIM_C, CLAIM_N, stealthA, AMOUNT);
        vm.prank(s1);
        vault.approveTransfer(dealId, 1, d);

        vm.prank(originator);
        vault.grantMandate(dealId, s1, 3, 10 * AMOUNT, expiresAt);
        assertEq(vault.getTransferApprovalCount(dealId, 1, d), 1);
    }

    // ---------------------------------------------------------------- K-3: thresholds above the signer cap

    function test_K3_ThresholdAboveSignerCapReverts() public {
        bytes32[] memory commitments = new bytes32[](1);
        commitments[0] = IN_C;
        uint8[] memory thresholds = new uint8[](1);
        thresholds[0] = 17;

        vm.startPrank(originator);
        qusdc.approve(address(vault), AMOUNT);
        vm.expectRevert(IConfidentialDealVault.InvalidCommitments.selector);
        vault.createAndFundDeal(dealId, SALT, keccak256("root"), AMOUNT, expiresAt, commitments, thresholds);
        vm.stopPrank();
    }

    function test_K3_ThresholdAtSignerCapSucceeds() public {
        bytes32[] memory commitments = new bytes32[](1);
        commitments[0] = IN_C;
        uint8[] memory thresholds = new uint8[](1);
        thresholds[0] = 16;

        vm.startPrank(originator);
        qusdc.approve(address(vault), AMOUNT);
        vault.createAndFundDeal(dealId, SALT, keccak256("root"), AMOUNT, expiresAt, commitments, thresholds);
        vm.stopPrank();

        assertEq(vault.getLegThreshold(dealId, 0), 16);
        assertEq(vault.getDeal(dealId).originator, originator);
    }

    // ---------------------------------------------------------------- W2: a note spends only under its own leg

    /// Leg 1 approvals must not spend the leg 0 note IN_C. The mock verifier accepts any proof, so only the
    /// vault's leg check stops this. The real JoinSplit circuit also hashes legIndex into every commitment.
    function test_W2_InputCommitmentCannotSpendOnAnotherLeg() public {
        _createDeal();
        bytes32 d = vault.joinSplitApprovalDigest(dealId, 1, IN_C, IN_N, _outs(OUT_A0, OUT_A1), _notes());
        vm.prank(s1);
        vault.approveTransfer(dealId, 1, d);

        vm.prank(spender);
        vm.expectRevert(IConfidentialDealVault.CommitmentLegMismatch.selector);
        vault.transferConfidentialNoteWithZKProof(dealId, 1, IN_C, IN_N, _outs(OUT_A0, OUT_A1), _notes(), hex"00");

        assertTrue(vault.isCommitmentActive(dealId, IN_C));
        assertFalse(vault.isNullifierSpent(IN_N));
    }

    function test_W2_ClaimCommitmentCannotClaimOnAnotherLeg() public {
        _createDeal();
        bytes32 cd = vault.claimApprovalDigest(dealId, 0, CLAIM_C, CLAIM_N, stealthA, AMOUNT);
        vm.prank(s1);
        vault.approveTransfer(dealId, 0, cd);

        bytes32[] memory p = new bytes32[](6);
        p[0] = dealId;
        p[1] = CLAIM_C;
        p[2] = CLAIM_N;
        p[3] = bytes32(AMOUNT);
        p[4] = bytes32(uint256(0));
        p[5] = bytes32(uint256(uint160(stealthA)));
        vm.prank(spender);
        vm.expectRevert(IConfidentialDealVault.CommitmentLegMismatch.selector);
        vault.claimWithZKProof(dealId, 0, CLAIM_C, CLAIM_N, stealthA, AMOUNT, hex"00", p);

        assertTrue(vault.isCommitmentActive(dealId, CLAIM_C));
    }

    /// Positive control: a note spends under the leg it was funded on.
    function test_W2_CommitmentSpendsOnItsOwnLeg() public {
        _createDeal();
        bytes32 d = vault.joinSplitApprovalDigest(dealId, 1, CLAIM_C, NULL_2, _outs(OUT_B0, OUT_B1), _notes());
        vm.prank(s1);
        vault.approveTransfer(dealId, 1, d);

        vm.prank(spender);
        vault.transferConfidentialNoteWithZKProof(dealId, 1, CLAIM_C, NULL_2, _outs(OUT_B0, OUT_B1), _notes(), hex"00");

        assertFalse(vault.isCommitmentActive(dealId, CLAIM_C));
        assertTrue(vault.isNullifierSpent(NULL_2));
        assertTrue(vault.isCommitmentActive(dealId, OUT_B0));
    }

    /// A JoinSplit output belongs to the leg of the JoinSplit that created it.
    function test_W2_OutputCannotSpendOnAnotherLeg() public {
        _createDeal();
        _approveJS(IN_C, IN_N, OUT_A0, OUT_A1);
        _spendJS(spender, IN_C, IN_N, OUT_A0, OUT_A1);

        bytes32 d = vault.joinSplitApprovalDigest(dealId, 1, OUT_A0, NULL_2, _outs(OUT_B0, OUT_B1), _notes());
        vm.prank(s1);
        vault.approveTransfer(dealId, 1, d);

        vm.prank(spender);
        vm.expectRevert(IConfidentialDealVault.CommitmentLegMismatch.selector);
        vault.transferConfidentialNoteWithZKProof(dealId, 1, OUT_A0, NULL_2, _outs(OUT_B0, OUT_B1), _notes(), hex"00");

        assertTrue(vault.isCommitmentActive(dealId, OUT_A0));
    }

    // ---------------------------------------------------------------- W1: a full leg frees a slot when a signer drops out

    bytes32 internal constant W1_C = keccak256("w1-commitment");
    bytes32 internal constant W1_N = keccak256("w1-nullifier");

    /// One-leg deal with threshold 16, and sixteen signers holding a leg 0 mandate that ends at `signerExpiry`.
    function _createSixteenSignerDeal(uint64 signerExpiry) internal returns (address[] memory signers) {
        bytes32[] memory commitments = new bytes32[](1);
        commitments[0] = W1_C;
        uint8[] memory thresholds = new uint8[](1);
        thresholds[0] = 16;

        vm.startPrank(originator);
        qusdc.approve(address(vault), AMOUNT);
        vault.createAndFundDeal(dealId, SALT, keccak256("root"), AMOUNT, expiresAt, commitments, thresholds);
        vm.stopPrank();

        signers = new address[](16);
        for (uint256 i = 0; i < 16; ++i) {
            signers[i] = makeAddr(string(abi.encodePacked("w1-signer", vm.toString(i))));
            vm.prank(originator);
            vault.grantMandate(dealId, signers[i], 1, AMOUNT, signerExpiry);
        }
    }

    function _approveLeg0(address who, bytes32 digest) internal {
        vm.prank(who);
        vault.approveTransfer(dealId, 0, digest);
    }

    /// A revoked signer's slot goes to a replacement, and the leg then settles at threshold 16.
    function test_W1_RevokedSlotGoesToReplacement() public {
        address[] memory signers = _createSixteenSignerDeal(expiresAt);
        bytes32 digest = vault.claimApprovalDigest(dealId, 0, W1_C, W1_N, stealthA, AMOUNT);
        for (uint256 i = 0; i < 16; ++i) _approveLeg0(signers[i], digest);
        assertEq(vault.getTransferApprovalCount(dealId, 0, digest), 16);

        vm.prank(originator);
        vault.revokeMandate(dealId, signers[0]);
        assertEq(vault.getTransferApprovalCount(dealId, 0, digest), 15);

        address replacement = makeAddr("w1-replacement");
        vm.prank(originator);
        vault.grantMandate(dealId, replacement, 1, AMOUNT, expiresAt);
        _approveLeg0(replacement, digest);
        assertEq(vault.getTransferApprovalCount(dealId, 0, digest), 16);

        zk.setValid(true);
        bytes32[] memory p = new bytes32[](6);
        p[0] = dealId;
        p[1] = W1_C;
        p[2] = W1_N;
        p[3] = bytes32(AMOUNT);
        p[4] = bytes32(uint256(0));
        p[5] = bytes32(uint256(uint160(stealthA)));
        vm.prank(replacement);
        vault.claimWithZKProof(dealId, 0, W1_C, W1_N, stealthA, AMOUNT, hex"00", p);

        assertEq(qusdc.balanceOf(stealthA), AMOUNT);
        assertFalse(vault.isCommitmentActive(dealId, W1_C));
    }

    /// An expired signer frees its slot the same way a revoked one does.
    function test_W1_ExpiredSlotIsReusable() public {
        address[] memory signers = _createSixteenSignerDeal(uint64(block.timestamp + 1 days));
        for (uint256 i = 1; i < 16; ++i) {
            // Keep these signers valid past day 1. Re-granting an unexpired, unrevoked mandate keeps its approvals.
            vm.prank(originator);
            vault.grantMandate(dealId, signers[i], 1, AMOUNT, expiresAt);
        }
        bytes32 digest = vault.claimApprovalDigest(dealId, 0, W1_C, W1_N, stealthA, AMOUNT);
        for (uint256 i = 0; i < 16; ++i) _approveLeg0(signers[i], digest);

        vm.warp(block.timestamp + 2 days);
        assertEq(vault.getTransferApprovalCount(dealId, 0, digest), 15);

        address replacement = makeAddr("w1-replacement");
        vm.prank(originator);
        vault.grantMandate(dealId, replacement, 1, AMOUNT, expiresAt);
        _approveLeg0(replacement, digest);
        assertEq(vault.getTransferApprovalCount(dealId, 0, digest), 16);
    }

    /// While all sixteen signers are live, a seventeenth signer is still rejected.
    function test_W1_FullLegOfLiveSignersRejectsNewSigner() public {
        address[] memory signers = _createSixteenSignerDeal(expiresAt);
        bytes32 digest = vault.claimApprovalDigest(dealId, 0, W1_C, W1_N, stealthA, AMOUNT);
        for (uint256 i = 0; i < 16; ++i) _approveLeg0(signers[i], digest);

        address extra = makeAddr("w1-extra");
        vm.prank(originator);
        vault.grantMandate(dealId, extra, 1, AMOUNT, expiresAt);
        vm.prank(extra);
        vm.expectRevert(IConfidentialDealVault.TooManyLegSigners.selector);
        vault.approveTransfer(dealId, 0, digest);
    }

    /// A replaced signer that is granted again cannot take back a live slot, and its old approval does not count.
    function test_W1_ReplacedSignerCannotRejoinWhileFull() public {
        address[] memory signers = _createSixteenSignerDeal(expiresAt);
        bytes32 digest = vault.claimApprovalDigest(dealId, 0, W1_C, W1_N, stealthA, AMOUNT);
        for (uint256 i = 0; i < 16; ++i) _approveLeg0(signers[i], digest);

        vm.prank(originator);
        vault.revokeMandate(dealId, signers[0]);
        address replacement = makeAddr("w1-replacement");
        vm.prank(originator);
        vault.grantMandate(dealId, replacement, 1, AMOUNT, expiresAt);
        _approveLeg0(replacement, digest);

        vm.prank(originator);
        vault.grantMandate(dealId, signers[0], 1, AMOUNT, expiresAt);
        assertEq(vault.getTransferApprovalCount(dealId, 0, digest), 16);

        vm.prank(signers[0]);
        vm.expectRevert(IConfidentialDealVault.TooManyLegSigners.selector);
        vault.approveTransfer(dealId, 0, digest);
        assertEq(vault.getTransferApprovalCount(dealId, 0, digest), 16);
    }
}
