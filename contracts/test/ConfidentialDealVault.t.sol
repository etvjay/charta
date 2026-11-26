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

    bytes32 internal constant DEAL_ID = keccak256("DEAL-2026-001");
    bytes32 internal constant DEAL_ROOT = keccak256("MERKLE-ROOT-001");
    bytes32 internal constant SALT_0 = keccak256("salt-0");
    bytes32 internal constant SALT_1 = keccak256("salt-1");

    function setUp() public {
        qusdc = new MockQUSDC();
        zkVerifier = new MockZKVerifier();
        vault = new ConfidentialDealVault(address(qusdc));
        qusdc.mint(originator, 100_000 * 1e6);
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
        vault.createAndFundDeal(DEAL_ID, DEAL_ROOT, totalAmount, expiresAt, commitments, thresholds);
        vm.stopPrank();
    }

    function test_Constructor_RevertsOnZeroToken() public {
        vm.expectRevert(IConfidentialDealVault.InvalidToken.selector);
        new ConfidentialDealVault(address(0));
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
        vault.createAndFundDeal(DEAL_ID, DEAL_ROOT, 0, expiresAt, emptyCommitments, emptyThresholds);

        vm.expectRevert(IConfidentialDealVault.InvalidDealRoot.selector);
        vault.createAndFundDeal(DEAL_ID, bytes32(0), 1_000 * 1e6, expiresAt, emptyCommitments, emptyThresholds);

        vm.expectRevert(IConfidentialDealVault.InvalidExpiry.selector);
        vault.createAndFundDeal(DEAL_ID, DEAL_ROOT, 1_000 * 1e6, uint64(block.timestamp), emptyCommitments, emptyThresholds);

        vm.expectRevert(IConfidentialDealVault.InvalidCommitments.selector);
        vault.createAndFundDeal(DEAL_ID, DEAL_ROOT, 1_000 * 1e6, expiresAt, emptyCommitments, emptyThresholds);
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
        vault.createAndFundDeal(DEAL_ID, DEAL_ROOT, 1_000 * 1e6, uint64(block.timestamp + 1 days), commitments, thresholds);
        vm.stopPrank();
    }

    function test_ApproveLeg_EnforcesMofNThresholdAndBlocksDuplicateSigner() public {
        (, , uint64 expiresAt) = _fundStandardDeal();

        vm.startPrank(originator);
        vault.grantMandate(DEAL_ID, freight, 1 << 1, 5_000 * 1e6, expiresAt);
        vault.grantMandate(DEAL_ID, qaInspector, 1 << 1, 5_000 * 1e6, expiresAt);
        vm.stopPrank();

        // First approval (1 of 2)
        vm.prank(freight);
        vault.approveLeg(DEAL_ID, 1);

        // Duplicate vote by same signer must revert
        vm.prank(freight);
        vm.expectRevert(IConfidentialDealVault.DuplicateSignerApproval.selector);
        vault.approveLeg(DEAL_ID, 1);

        // Claiming before 2-of-2 threshold must revert
        vm.prank(freight);
        vm.expectRevert(IConfidentialDealVault.InsufficientApprovals.selector);
        vault.claimToStealth(DEAL_ID, 1, freight, 5_000 * 1e6, SALT_1);

        // Second unique approval (2 of 2)
        vm.prank(qaInspector);
        vault.approveLeg(DEAL_ID, 1);

        // Now claim succeeds
        vm.prank(freight);
        vault.claimToStealth(DEAL_ID, 1, freight, 5_000 * 1e6, SALT_1);
        assertEq(qusdc.balanceOf(freight), 5_000 * 1e6);
    }

    function test_ClaimToStealth_VerifiesCommitmentMandateAndPaysStealthAddress() public {
        (bytes32 c0, , uint64 expiresAt) = _fundStandardDeal();

        vm.prank(originator);
        vault.grantMandate(DEAL_ID, supplier, 1 << 0, 10_000 * 1e6, expiresAt);

        vm.prank(supplier);
        vault.approveLeg(DEAL_ID, 0);

        bytes32 expectedNullifier = keccak256(abi.encode(c0, stealthOut));

        vm.prank(supplier);
        vm.expectEmit(true, true, true, true);
        emit IConfidentialDealVault.NoteSpent(DEAL_ID, 0, c0, expectedNullifier);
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

        vm.startPrank(supplier);
        vault.approveLeg(DEAL_ID, 0);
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

        vm.startPrank(supplier);
        vault.approveLeg(DEAL_ID, 0);
        vm.expectRevert(IConfidentialDealVault.ExceedsMandateCap.selector);
        vault.claimToStealth(DEAL_ID, 0, stealthOut, 10_000 * 1e6, SALT_0);

        // Wrong legMask (leg 1 not in mask)
        vm.expectRevert(IConfidentialDealVault.UnauthorizedMandate.selector);
        vault.approveLeg(DEAL_ID, 1);
        vm.stopPrank();
    }

    function test_ClaimToStealth_RevertsAfterRevokeMandateOrExpiry() public {
        (, , uint64 expiresAt) = _fundStandardDeal();

        vm.startPrank(originator);
        vault.grantMandate(DEAL_ID, supplier, 1 << 0, 10_000 * 1e6, expiresAt);
        vm.stopPrank();

        vm.prank(supplier);
        vault.approveLeg(DEAL_ID, 0);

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

    function test_TransferConfidentialNote_SplitsNoteWithoutExternalERC20Transfer() public {
        (, , uint64 expiresAt) = _fundStandardDeal();

        vm.prank(originator);
        vault.grantMandate(DEAL_ID, supplier, 1 << 0, 10_000 * 1e6, expiresAt);

        vm.prank(supplier);
        vault.approveLeg(DEAL_ID, 0);

        bytes32 outSalt1 = keccak256("split-1");
        bytes32 outSalt2 = keccak256("split-2");
        bytes32 outC1 = _commitment(DEAL_ID, 0, stealthSplit1, 6_000 * 1e6, outSalt1);
        bytes32 outC2 = _commitment(DEAL_ID, 0, stealthSplit2, 4_000 * 1e6, outSalt2);

        address[] memory outRecipients = new address[](2);
        outRecipients[0] = stealthSplit1;
        outRecipients[1] = stealthSplit2;

        uint256[] memory outAmounts = new uint256[](2);
        outAmounts[0] = 6_000 * 1e6;
        outAmounts[1] = 4_000 * 1e6;

        bytes32[] memory outSalts = new bytes32[](2);
        outSalts[0] = outSalt1;
        outSalts[1] = outSalt2;

        uint256 vaultBalBefore = qusdc.balanceOf(address(vault));

        vm.prank(supplier);
        vault.transferConfidentialNote(DEAL_ID, 0, stealthOut, 10_000 * 1e6, SALT_0, outRecipients, outAmounts, outSalts);

        // Vault balance unchanged (zero external ERC-20 transfer)
        assertEq(qusdc.balanceOf(address(vault)), vaultBalBefore);
        assertTrue(vault.isCommitmentActive(DEAL_ID, outC1));
        assertTrue(vault.isCommitmentActive(DEAL_ID, outC2));

        // Split note can later be claimed to stealthSplit1
        vm.prank(supplier);
        vault.claimToStealth(DEAL_ID, 0, stealthSplit1, 6_000 * 1e6, outSalt1);
        assertEq(qusdc.balanceOf(stealthSplit1), 6_000 * 1e6);
    }

    function test_ClaimWithZKProof_DelegatesToPluggableIZKVerifier() public {
        (bytes32 c0, , uint64 expiresAt) = _fundStandardDeal();

        vault.setZKVerifier(address(zkVerifier));

        vm.prank(originator);
        vault.grantMandate(DEAL_ID, supplier, 1 << 0, 10_000 * 1e6, expiresAt);
        vm.prank(supplier);
        vault.approveLeg(DEAL_ID, 0);

        bytes32 nullifier = keccak256(abi.encode(c0, stealthOut));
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
        bytes32 dealId = keccak256("DEAL-RELAY-001");
        {
            uint64 expiresAt = uint64(block.timestamp + 7 days);
            bytes32[] memory commitments = new bytes32[](1);
            commitments[0] = _commitment(dealId, 0, stealthOut, totalAmount, SALT_0);
            uint8[] memory thresholds = new uint8[](1);
            thresholds[0] = 1;

            vm.startPrank(originator);
            qusdc.approve(address(vault), totalAmount);
            vault.createAndFundDeal(dealId, DEAL_ROOT, totalAmount, expiresAt, commitments, thresholds);
            vault.grantMandate(dealId, supAddr, 1 << 0, totalAmount, expiresAt);
            vm.stopPrank();
        }

        vm.prank(supAddr);
        vault.approveLeg(dealId, 0);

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
        bytes32 dealId = keccak256("DEAL-RELAY-002");
        {
            uint64 expiresAt = uint64(block.timestamp + 7 days);
            bytes32[] memory commitments = new bytes32[](1);
            commitments[0] = _commitment(dealId, 0, stealthOut, totalAmount, SALT_0);
            uint8[] memory thresholds = new uint8[](1);
            thresholds[0] = 1;

            vm.startPrank(originator);
            qusdc.approve(address(vault), totalAmount);
            vault.createAndFundDeal(dealId, DEAL_ROOT, totalAmount, expiresAt, commitments, thresholds);
            vault.grantMandate(dealId, supAddr, 1 << 0, totalAmount, expiresAt);
            vm.stopPrank();
        }

        vm.prank(supAddr);
        vault.approveLeg(dealId, 0);

        uint256 deadline = block.timestamp + 60;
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
