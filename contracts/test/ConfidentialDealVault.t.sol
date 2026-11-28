// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MockQUSDC} from "../src/mocks/MockQUSDC.sol";
import {MockZKVerifier} from "../src/mocks/MockZKVerifier.sol";
import {IConfidentialDealVault} from "../src/interfaces/IConfidentialDealVault.sol";
import {ConfidentialDealVault} from "../src/ConfidentialDealVault.sol";

contract ConfidentialDealVaultTest is Test {
    MockQUSDC internal qusdc;
    MockZKVerifier internal zkVerifier;
    ConfidentialDealVault internal vault;

    address internal originator = makeAddr("originator");
    address internal supplier = makeAddr("supplier");
    address internal freight = makeAddr("freight");
    address internal qaInspector = makeAddr("qaInspector");
    address internal stealthOut = makeAddr("stealthOut");
    address internal stealthSplit1 = makeAddr("stealthSplit1");
    address internal stealthSplit2 = makeAddr("stealthSplit2");

    bytes32 internal constant DEAL_SALT = keccak256("DEAL-SALT-2026-001");
    bytes32 internal DEAL_ID;
    bytes32 internal constant DEAL_ROOT = keccak256("MERKLE-ROOT-001");
    bytes32 internal constant SALT_0 = keccak256("salt-0");
    bytes32 internal constant SALT_1 = keccak256("salt-1");

    function setUp() public {
        qusdc = new MockQUSDC();
        zkVerifier = new MockZKVerifier();
        vault = new ConfidentialDealVault(address(qusdc), address(zkVerifier), address(0));
        qusdc.mint(originator, 100_000 * 1e6);
        DEAL_ID = _dealId(originator, DEAL_SALT);
    }

    function _dealId(address creator, bytes32 salt) internal pure returns (bytes32) {
        return bytes32(uint256(keccak256(abi.encode(creator, salt))) >> 3);
    }

    function _commitment(
        bytes32 dealId,
        uint8 legIndex,
        address recipient,
        uint256 amount,
        bytes32 salt
    ) internal pure returns (bytes32) {
        return keccak256(abi.encode(dealId, legIndex, recipient, amount, salt));
    }

    function _nullifier(bytes32 commitment, address stealth) internal pure returns (bytes32) {
        return keccak256(abi.encode(commitment, stealth));
    }

    /// Digest the vault recomputes for claimToStealth / claimToStealthBySig with these arguments.
    function _claimDigest(
        bytes32 dealId,
        uint8 legIndex,
        address stealth,
        uint256 amount,
        bytes32 salt
    ) internal view returns (bytes32) {
        bytes32 c = _commitment(dealId, legIndex, stealth, amount, salt);
        return vault.claimApprovalDigest(dealId, legIndex, c, _nullifier(c, stealth), stealth, amount);
    }

    /// Digest the vault recomputes for claimWithZKProof when the caller passes commitment and nullifier.
    function _zkClaimDigest(
        bytes32 dealId,
        uint8 legIndex,
        bytes32 commitment,
        bytes32 nullifier,
        address stealth,
        uint256 amount
    ) internal view returns (bytes32) {
        return vault.claimApprovalDigest(dealId, legIndex, commitment, nullifier, stealth, amount);
    }

    /// Records one signer's approval of one exact transfer digest.
    function _approveDigest(address signer, bytes32 dealId, uint8 legIndex, bytes32 digest) internal {
        vm.prank(signer);
        vault.approveTransfer(dealId, legIndex, digest);
    }

    /// Approves the stealth claim of (dealId, legIndex, stealth, amount, salt).
    function _approveClaim(
        address signer,
        bytes32 dealId,
        uint8 legIndex,
        address stealth,
        uint256 amount,
        bytes32 salt
    ) internal {
        _approveDigest(signer, dealId, legIndex, _claimDigest(dealId, legIndex, stealth, amount, salt));
    }

    /// Approves the claimWithZKProof transfer with the given commitment and nullifier.
    function _approveZKClaim(
        address signer,
        bytes32 dealId,
        uint8 legIndex,
        bytes32 commitment,
        bytes32 nullifier,
        address stealth,
        uint256 amount
    ) internal {
        _approveDigest(signer, dealId, legIndex, _zkClaimDigest(dealId, legIndex, commitment, nullifier, stealth, amount));
    }

    function _fundStandardDeal() internal returns (bytes32 c0, bytes32 c1, uint64 expiresAt) {
        uint256 totalAmount = 15_000 * 1e6; // 10k supplier + 5k freight
        expiresAt = uint64(block.timestamp + 7 days);

        c0 = _commitment(DEAL_ID, 0, stealthOut, 10_000 * 1e6, SALT_0);
        c1 = _commitment(DEAL_ID, 1, freight, 5_000 * 1e6, SALT_1);

        bytes32[] memory commitments = new bytes32[](2);
        commitments[0] = c0;
        commitments[1] = c1;

        uint8[] memory thresholds = new uint8[](2);
        thresholds[0] = 1;
        thresholds[1] = 2; // M-of-N: requires 2 approvers

        vm.startPrank(originator);
        qusdc.approve(address(vault), totalAmount);
        vault.createAndFundDeal(DEAL_ID, DEAL_SALT, DEAL_ROOT, totalAmount, expiresAt, commitments, thresholds);
        vm.stopPrank();
    }

    function test_Constructor_RevertsOnZeroToken() public {
        vm.expectRevert(IConfidentialDealVault.InvalidToken.selector);
        new ConfidentialDealVault(address(0), address(zkVerifier), address(0));
    }

    function test_CreateAndFundDeal_StoresRootCommitmentsAndTransfersQUSDC() public {
        (bytes32 c0, bytes32 c1, uint64 expiresAt) = _fundStandardDeal();

        assertEq(qusdc.decimals(), 6);
        assertEq(qusdc.balanceOf(address(vault)), 15_000 * 1e6);

        IConfidentialDealVault.Deal memory deal = vault.getDeal(DEAL_ID);
        assertEq(deal.originator, originator);
        assertEq(deal.dealRoot, DEAL_ROOT);
        assertEq(deal.totalFunded, 15_000 * 1e6);
        assertEq(deal.remainingBalance, 15_000 * 1e6);
        assertEq(deal.expiresAt, expiresAt);
        assertEq(deal.legCount, 2);
        assertFalse(deal.cancelled);

        assertTrue(vault.isCommitmentActive(DEAL_ID, c0));
        assertTrue(vault.isCommitmentActive(DEAL_ID, c1));
        assertEq(vault.getLegThreshold(DEAL_ID, 0), 1);
        assertEq(vault.getLegThreshold(DEAL_ID, 1), 2);
    }

    function test_CreateAndFundDeal_RevertsOnInvalidInputs() public {
        uint64 expiresAt = uint64(block.timestamp + 7 days);
        bytes32[] memory emptyCommitments = new bytes32[](0);
        uint8[] memory emptyThresholds = new uint8[](0);

        vm.startPrank(originator);
        vm.expectRevert(IConfidentialDealVault.InvalidAmount.selector);
        vault.createAndFundDeal(DEAL_ID, DEAL_SALT, DEAL_ROOT, 0, expiresAt, emptyCommitments, emptyThresholds);

        vm.expectRevert(IConfidentialDealVault.InvalidDealRoot.selector);
        vault.createAndFundDeal(DEAL_ID, DEAL_SALT, bytes32(0), 1_000 * 1e6, expiresAt, emptyCommitments, emptyThresholds);

        vm.expectRevert(IConfidentialDealVault.InvalidExpiry.selector);
        vault.createAndFundDeal(DEAL_ID, DEAL_SALT, DEAL_ROOT, 1_000 * 1e6, uint64(block.timestamp), emptyCommitments, emptyThresholds);

        vm.expectRevert(IConfidentialDealVault.InvalidCommitments.selector);
        vault.createAndFundDeal(DEAL_ID, DEAL_SALT, DEAL_ROOT, 1_000 * 1e6, expiresAt, emptyCommitments, emptyThresholds);
        vm.stopPrank();
    }

    function test_CreateAndFundDeal_RevertsOnDuplicateDealId() public {
        _fundStandardDeal();
        bytes32[] memory commitments = new bytes32[](1);
        commitments[0] = keccak256("other");
        uint8[] memory thresholds = new uint8[](1);
        thresholds[0] = 1;

        vm.startPrank(originator);
        qusdc.approve(address(vault), 1_000 * 1e6);
        vm.expectRevert(IConfidentialDealVault.DealAlreadyExists.selector);
        vault.createAndFundDeal(DEAL_ID, DEAL_SALT, DEAL_ROOT, 1_000 * 1e6, uint64(block.timestamp + 1 days), commitments, thresholds);
        vm.stopPrank();
    }

    function test_ApproveTransfer_EnforcesMofNThresholdAndBlocksDuplicateSigner() public {
        (, , uint64 expiresAt) = _fundStandardDeal();

        vm.startPrank(originator);
        vault.grantMandate(DEAL_ID, freight, 1 << 1, 5_000 * 1e6, expiresAt);
        vault.grantMandate(DEAL_ID, qaInspector, 1 << 1, 5_000 * 1e6, expiresAt);
        vm.stopPrank();

        bytes32 digest = _claimDigest(DEAL_ID, 1, freight, 5_000 * 1e6, SALT_1);

        // First approval (1 of 2)
        _approveDigest(freight, DEAL_ID, 1, digest);

        // Duplicate approval of the same transfer by the same signer must revert
        vm.prank(freight);
        vm.expectRevert(IConfidentialDealVault.DuplicateSignerApproval.selector);
        vault.approveTransfer(DEAL_ID, 1, digest);

        // Claiming before 2-of-2 threshold must revert
        vm.prank(freight);
        vm.expectRevert(IConfidentialDealVault.InsufficientApprovals.selector);
        vault.claimToStealth(DEAL_ID, 1, freight, 5_000 * 1e6, SALT_1);

        // Second unique approval (2 of 2)
        _approveDigest(qaInspector, DEAL_ID, 1, digest);
        assertEq(vault.getTransferApprovalCount(DEAL_ID, 1, digest), 2);

        // Now claim succeeds
        vm.prank(freight);
        vault.claimToStealth(DEAL_ID, 1, freight, 5_000 * 1e6, SALT_1);
        assertEq(qusdc.balanceOf(freight), 5_000 * 1e6);
    }

    function test_ClaimToStealth_VerifiesCommitmentMandateAndPaysStealthAddress() public {
        (bytes32 c0, , uint64 expiresAt) = _fundStandardDeal();

        vm.prank(originator);
        vault.grantMandate(DEAL_ID, supplier, 1 << 0, 10_000 * 1e6, expiresAt);

        _approveClaim(supplier, DEAL_ID, 0, stealthOut, 10_000 * 1e6, SALT_0);

        bytes32 expectedNullifier = keccak256(abi.encode(c0, stealthOut));

        vm.prank(supplier);
        vm.expectEmit(true, true, false, true);
        emit IConfidentialDealVault.NoteSpent(DEAL_ID, 0, expectedNullifier);
        vault.claimToStealth(DEAL_ID, 0, stealthOut, 10_000 * 1e6, SALT_0);

        assertEq(qusdc.balanceOf(stealthOut), 10_000 * 1e6);
        assertFalse(vault.isCommitmentActive(DEAL_ID, c0));
        assertTrue(vault.isNullifierSpent(expectedNullifier));
        assertEq(vault.getDeal(DEAL_ID).remainingBalance, 5_000 * 1e6);
    }

    function test_ClaimToStealth_RevertsOnNullifierReplay() public {
        (, , uint64 expiresAt) = _fundStandardDeal();

        vm.prank(originator);
        vault.grantMandate(DEAL_ID, supplier, 1 << 0, 10_000 * 1e6, expiresAt);

        _approveClaim(supplier, DEAL_ID, 0, stealthOut, 10_000 * 1e6, SALT_0);

        vm.startPrank(supplier);
        vault.claimToStealth(DEAL_ID, 0, stealthOut, 10_000 * 1e6, SALT_0);

        vm.expectRevert(IConfidentialDealVault.NullifierAlreadySpent.selector);
        vault.claimToStealth(DEAL_ID, 0, stealthOut, 10_000 * 1e6, SALT_0);
        vm.stopPrank();
    }

    function test_ClaimToStealth_RevertsOnExceedingMandateCapOrWrongLegMask() public {
        (, , uint64 expiresAt) = _fundStandardDeal();

        // Cap below leg amount (9k < 10k) and legMask only for leg 0
        vm.prank(originator);
        vault.grantMandate(DEAL_ID, supplier, 1 << 0, 9_000 * 1e6, expiresAt);

        _approveClaim(supplier, DEAL_ID, 0, stealthOut, 10_000 * 1e6, SALT_0);
        // A transfer on leg 1, which is not in the mandate's legMask
        bytes32 leg1Digest = _claimDigest(DEAL_ID, 1, freight, 5_000 * 1e6, SALT_1);

        vm.startPrank(supplier);
        vm.expectRevert(IConfidentialDealVault.ExceedsMandateCap.selector);
        vault.claimToStealth(DEAL_ID, 0, stealthOut, 10_000 * 1e6, SALT_0);

        // Wrong legMask (leg 1 not in mask)
        vm.expectRevert(IConfidentialDealVault.UnauthorizedMandate.selector);
        vault.approveTransfer(DEAL_ID, 1, leg1Digest);
        vm.stopPrank();
    }

    function test_ClaimToStealth_RevertsAfterRevokeMandateOrExpiry() public {
        (, , uint64 expiresAt) = _fundStandardDeal();

        vm.startPrank(originator);
        vault.grantMandate(DEAL_ID, supplier, 1 << 0, 10_000 * 1e6, expiresAt);
        vm.stopPrank();

        _approveClaim(supplier, DEAL_ID, 0, stealthOut, 10_000 * 1e6, SALT_0);

        // Instant revocation by originator
        vm.prank(originator);
        vault.revokeMandate(DEAL_ID, supplier);

        vm.prank(supplier);
        vm.expectRevert(IConfidentialDealVault.MandateRevokedError.selector);
        vault.claimToStealth(DEAL_ID, 0, stealthOut, 10_000 * 1e6, SALT_0);

        // Re-grant with short expiry, then warp past expiry
        uint64 shortExp = uint64(block.timestamp + 100);
        vm.prank(originator);
        vault.grantMandate(DEAL_ID, supplier, 1 << 0, 10_000 * 1e6, shortExp);

        vm.warp(shortExp + 1);
        vm.prank(supplier);
        vm.expectRevert(IConfidentialDealVault.MandateExpired.selector);
        vault.claimToStealth(DEAL_ID, 0, stealthOut, 10_000 * 1e6, SALT_0);
    }

    /// Ported from the removed non-ZK split test (transferConfidentialNote). A split is now a JoinSplit
    /// proof spend, so this test deploys the vault with a JoinSplit verifier. The mock accepts any proof,
    /// so the test isolates the vault's bookkeeping: no ERC-20 moves on a split, the deal balance is
    /// unchanged, the input is spent, the outputs become active, and an output can be claimed later.
    /// Value conservation (6k + 4k = 10k) is enforced by the JoinSplit circuit, not by the vault, which
    /// never sees the amounts; PlonkVerifiers.t.sol covers that with a real proof.
    function test_JoinSplit_SplitMovesNoERC20AndOutputsAreClaimable() public {
        vault = new ConfidentialDealVault(address(qusdc), address(zkVerifier), address(zkVerifier));
        zkVerifier.setValid(true);
        (bytes32 c0, , uint64 expiresAt) = _fundStandardDeal();

        vm.prank(originator);
        vault.grantMandate(DEAL_ID, supplier, 1 << 0, 10_000 * 1e6, expiresAt);

        bytes32 inNullifier = _nullifier(c0, stealthOut);
        bytes32 outSalt1 = keccak256("split-1");
        bytes32 outSalt2 = keccak256("split-2");
        bytes32 outC1 = _commitment(DEAL_ID, 0, stealthSplit1, 6_000 * 1e6, outSalt1);
        bytes32 outC2 = _commitment(DEAL_ID, 0, stealthSplit2, 4_000 * 1e6, outSalt2);
        bytes32[2] memory outs = [outC1, outC2];
        bytes[2] memory notes = [bytes("enc-split-1"), bytes("enc-split-2")];

        bytes32 splitDigest = vault.joinSplitApprovalDigest(DEAL_ID, 0, c0, inNullifier, outs, notes);
        _approveDigest(supplier, DEAL_ID, 0, splitDigest);

        uint256 vaultBalBefore = qusdc.balanceOf(address(vault));
        vm.prank(supplier);
        vault.transferConfidentialNoteWithZKProof(DEAL_ID, 0, c0, inNullifier, outs, notes, hex"00");

        // Vault balance unchanged (zero external ERC-20 transfer) and the deal balance is untouched
        assertEq(qusdc.balanceOf(address(vault)), vaultBalBefore);
        assertEq(vault.getDeal(DEAL_ID).remainingBalance, 15_000 * 1e6);
        assertFalse(vault.isCommitmentActive(DEAL_ID, c0));
        assertTrue(vault.isNullifierSpent(inNullifier));
        assertTrue(vault.isCommitmentActive(DEAL_ID, outC1));
        assertTrue(vault.isCommitmentActive(DEAL_ID, outC2));

        // Split output can later be claimed to stealthSplit1
        _approveClaim(supplier, DEAL_ID, 0, stealthSplit1, 6_000 * 1e6, outSalt1);
        vm.prank(supplier);
        vault.claimToStealth(DEAL_ID, 0, stealthSplit1, 6_000 * 1e6, outSalt1);
        assertEq(qusdc.balanceOf(stealthSplit1), 6_000 * 1e6);
        assertEq(vault.getDeal(DEAL_ID).remainingBalance, 9_000 * 1e6);
    }

    function test_ClaimWithZKProof_DelegatesToPluggableIZKVerifier() public {
        (bytes32 c0, , uint64 expiresAt) = _fundStandardDeal();

        vm.prank(originator);
        vault.grantMandate(DEAL_ID, supplier, 1 << 0, 10_000 * 1e6, expiresAt);

        bytes32 nullifier = keccak256(abi.encode(c0, stealthOut));
        _approveZKClaim(supplier, DEAL_ID, 0, c0, nullifier, stealthOut, 10_000 * 1e6);

        bytes32[] memory publicInputs = new bytes32[](6);
        publicInputs[0] = DEAL_ID;
        publicInputs[1] = c0;
        publicInputs[2] = nullifier;
        publicInputs[3] = bytes32(uint256(10_000 * 1e6));
        publicInputs[4] = bytes32(uint256(0));
        publicInputs[5] = bytes32(uint256(uint160(stealthOut)));

        zkVerifier.setValid(true);

        // Wrong legIndex in publicInputs must revert (RT-002)
        bytes32[] memory badLegInputs = new bytes32[](6);
        badLegInputs[0] = DEAL_ID;
        badLegInputs[1] = c0;
        badLegInputs[2] = nullifier;
        badLegInputs[3] = bytes32(uint256(10_000 * 1e6));
        badLegInputs[4] = bytes32(uint256(1));
        badLegInputs[5] = bytes32(uint256(uint160(stealthOut)));

        vm.prank(supplier);
        vm.expectRevert(IConfidentialDealVault.InvalidZKProof.selector);
        vault.claimWithZKProof(DEAL_ID, 0, c0, nullifier, stealthOut, 10_000 * 1e6, hex"deadbeef", badLegInputs);

        vm.prank(supplier);
        vault.claimWithZKProof(DEAL_ID, 0, c0, nullifier, stealthOut, 10_000 * 1e6, hex"deadbeef", publicInputs);
        assertEq(qusdc.balanceOf(stealthOut), 10_000 * 1e6);
        assertTrue(vault.isNullifierSpent(nullifier));
    }

    function test_RefundExpiredDeal_ReturnsUnspentBalanceOnlyAfterExpiry() public {
        (, , uint64 expiresAt) = _fundStandardDeal();

        vm.prank(originator);
        vm.expectRevert(IConfidentialDealVault.DealNotExpired.selector);
        vault.refundExpiredDeal(DEAL_ID);

        vm.warp(expiresAt + 1);
        uint256 origBefore = qusdc.balanceOf(originator);
        vm.prank(originator);
        vault.refundExpiredDeal(DEAL_ID);

        assertEq(qusdc.balanceOf(originator) - origBefore, 15_000 * 1e6);
        assertEq(vault.getDeal(DEAL_ID).remainingBalance, 0);
        assertTrue(vault.getDeal(DEAL_ID).cancelled);
    }

    function _signClaim(
        uint256 pk,
        bytes32 dealId,
        uint8 legIndex,
        address recipient,
        uint256 amount,
        bytes32 salt,
        address actor,
        uint256 deadline
    ) internal view returns (bytes memory) {
        bytes32 structHash = keccak256(
            abi.encode(vault.CLAIM_TYPEHASH(), dealId, legIndex, recipient, amount, salt, actor, deadline)
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", vault.DOMAIN_SEPARATOR(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    function test_ClaimToStealthBySig_RelayerSubmitsWithoutLinkingActorMsgSender() public {
        uint256 supPk = 0xA11CE;
        address supAddr = vm.addr(supPk);
        address relayer = makeAddr("neutralRelayer");

        uint256 totalAmount = 10_000 * 1e6;
        bytes32 relaySalt = keccak256("RELAY-SALT-001");
        bytes32 dealId = _dealId(originator, relaySalt);
        {
            uint64 expiresAt = uint64(block.timestamp + 7 days);
            bytes32[] memory commitments = new bytes32[](1);
            commitments[0] = _commitment(dealId, 0, stealthOut, totalAmount, SALT_0);
            uint8[] memory thresholds = new uint8[](1);
            thresholds[0] = 1;

            vm.startPrank(originator);
            qusdc.approve(address(vault), totalAmount);
            vault.createAndFundDeal(dealId, relaySalt, DEAL_ROOT, totalAmount, expiresAt, commitments, thresholds);
            vault.grantMandate(dealId, supAddr, 1 << 0, totalAmount, expiresAt);
            vm.stopPrank();
        }

        _approveClaim(supAddr, dealId, 0, stealthOut, totalAmount, SALT_0);

        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _signClaim(supPk, dealId, 0, stealthOut, totalAmount, SALT_0, supAddr, deadline);

        // Neutral relayer submits; supAddr is NOT msg.sender
        vm.prank(relayer);
        vault.claimToStealthBySig(dealId, 0, stealthOut, totalAmount, SALT_0, supAddr, deadline, sig);

        assertEq(qusdc.balanceOf(stealthOut), totalAmount);

        // Replay must revert with NullifierAlreadySpent
        vm.prank(relayer);
        vm.expectRevert(IConfidentialDealVault.NullifierAlreadySpent.selector);
        vault.claimToStealthBySig(dealId, 0, stealthOut, totalAmount, SALT_0, supAddr, deadline, sig);
    }

    function test_ClaimToStealthBySig_RevertsOnExpiredDeadlineOrWrongSigner() public {
        uint256 supPk = 0xA11CE;
        address supAddr = vm.addr(supPk);
        address relayer = makeAddr("neutralRelayer");

        uint256 totalAmount = 10_000 * 1e6;
        bytes32 relaySalt = keccak256("RELAY-SALT-002");
        bytes32 dealId = _dealId(originator, relaySalt);
        {
            uint64 expiresAt = uint64(block.timestamp + 7 days);
            bytes32[] memory commitments = new bytes32[](1);
            commitments[0] = _commitment(dealId, 0, stealthOut, totalAmount, SALT_0);
            uint8[] memory thresholds = new uint8[](1);
            thresholds[0] = 1;

            vm.startPrank(originator);
            qusdc.approve(address(vault), totalAmount);
            vault.createAndFundDeal(dealId, relaySalt, DEAL_ROOT, totalAmount, expiresAt, commitments, thresholds);
            vault.grantMandate(dealId, supAddr, 1 << 0, totalAmount, expiresAt);
            vm.stopPrank();
        }

        _approveClaim(supAddr, dealId, 0, stealthOut, totalAmount, SALT_0);

        // vm.getBlockTimestamp, not block.timestamp: via-ir can re-read TIMESTAMP after vm.warp.
        uint256 deadline = vm.getBlockTimestamp() + 60;
        bytes memory badSig = _signClaim(0xBAD, dealId, 0, stealthOut, totalAmount, SALT_0, supAddr, deadline);

        vm.prank(relayer);
        vm.expectRevert(IConfidentialDealVault.InvalidSignature.selector);
        vault.claimToStealthBySig(dealId, 0, stealthOut, totalAmount, SALT_0, supAddr, deadline, badSig);

        vm.warp(deadline + 1);
        bytes memory expiredSig = _signClaim(supPk, dealId, 0, stealthOut, totalAmount, SALT_0, supAddr, deadline);

        vm.prank(relayer);
        vm.expectRevert(IConfidentialDealVault.SignatureExpired.selector);
        vault.claimToStealthBySig(dealId, 0, stealthOut, totalAmount, SALT_0, supAddr, deadline, expiredSig);
    }
}
