// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MockQUSDC} from "../src/mocks/MockQUSDC.sol";
import {MockZKVerifier} from "../src/mocks/MockZKVerifier.sol";
import {IConfidentialDealVault} from "../src/interfaces/IConfidentialDealVault.sol";
import {ConfidentialDealVault} from "../src/ConfidentialDealVault.sol";

contract ConfidentialDealVaultHardeningTest is Test {
    MockQUSDC internal qusdc;
    MockZKVerifier internal zkVerifier;
    ConfidentialDealVault internal vault;

    address internal originator = makeAddr("originator");
    address internal attacker = makeAddr("attacker");
    address internal freight = makeAddr("freight");
    address internal qaInspector = makeAddr("qaInspector");
    address internal inspectorReplacement = makeAddr("inspectorReplacement");
    address internal supplier = makeAddr("supplier");
    address internal stealthOut = makeAddr("stealthOut");

    bytes32 internal constant DEAL_SALT = keccak256("HARDENING-SALT-001");
    bytes32 internal constant DEAL_ROOT = keccak256("HARDENING-ROOT-001");
    bytes32 internal constant SALT_0 = keccak256("hardening-salt-0");
    bytes32 internal constant SALT_1 = keccak256("hardening-salt-1");

    uint256 internal constant LEG0_AMOUNT = 10_000 * 1e6;
    uint256 internal constant LEG1_AMOUNT = 5_000 * 1e6;
    uint256 internal constant FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617;

    function setUp() public {
        qusdc = new MockQUSDC();
        zkVerifier = new MockZKVerifier();
        vault = new ConfidentialDealVault(address(qusdc), address(0), address(0));
        qusdc.mint(originator, 100_000 * 1e6);
        qusdc.mint(attacker, 100_000 * 1e6);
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

    /// Digest the vault recomputes for claimToStealth / claimToStealthBySig with these arguments.
    function _claimDigest(
        bytes32 dealId,
        uint8 legIndex,
        address stealth,
        uint256 amount,
        bytes32 salt
    ) internal view returns (bytes32) {
        bytes32 c = _commitment(dealId, legIndex, stealth, amount, salt);
        return vault.claimApprovalDigest(dealId, legIndex, c, keccak256(abi.encode(c, stealth)), stealth, amount);
    }

    /// Records one signer's approval of one exact transfer digest.
    function _approveDigest(address signer, bytes32 dealId, uint8 legIndex, bytes32 digest) internal {
        vm.prank(signer);
        vault.approveTransfer(dealId, legIndex, digest);
    }

    /// Leg 0: threshold 1, 10k to stealthOut. Leg 1: threshold 2, 5k to freight.
    function _createDeal() internal returns (bytes32 dealId, uint64 expiresAt) {
        dealId = _dealId(originator, DEAL_SALT);
        expiresAt = uint64(block.timestamp + 7 days);

        bytes32[] memory commitments = new bytes32[](2);
        commitments[0] = _commitment(dealId, 0, stealthOut, LEG0_AMOUNT, SALT_0);
        commitments[1] = _commitment(dealId, 1, freight, LEG1_AMOUNT, SALT_1);
        uint8[] memory thresholds = new uint8[](2);
        thresholds[0] = 1;
        thresholds[1] = 2;

        vm.startPrank(originator);
        qusdc.approve(address(vault), LEG0_AMOUNT + LEG1_AMOUNT);
        vault.createAndFundDeal(
            dealId, DEAL_SALT, DEAL_ROOT, LEG0_AMOUNT + LEG1_AMOUNT, expiresAt, commitments, thresholds
        );
        vm.stopPrank();
    }

    // ---------------------------------------------------------------- A. admin trust removed

    function test_SetZKVerifier_IsNotCallable() public {
        (bool okZK,) = address(vault).call(
            abi.encodeWithSignature("setZKVerifier(address)", address(zkVerifier))
        );
        (bool okJS,) = address(vault).call(
            abi.encodeWithSignature("setJoinSplitVerifier(address)", address(zkVerifier))
        );
        assertFalse(okZK);
        assertFalse(okJS);
    }

    function test_Constructor_StoresVerifierAddresses() public {
        ConfidentialDealVault v = new ConfidentialDealVault(
            address(qusdc), address(zkVerifier), address(0xBEEF)
        );
        assertEq(address(v.settlementToken()), address(qusdc));
        assertEq(address(v.zkVerifier()), address(zkVerifier));
        assertEq(address(v.joinSplitVerifier()), address(0xBEEF));
    }

    function test_Constructor_RevertsOnZeroTokenEvenWithVerifiers() public {
        vm.expectRevert(IConfidentialDealVault.InvalidToken.selector);
        new ConfidentialDealVault(address(0), address(zkVerifier), address(zkVerifier));
    }

    function test_ZKClaim_RevertsZKVerifierNotSetWhenVerifierIsZero() public {
        bytes32[] memory publicInputs = new bytes32[](6);
        vm.expectRevert(IConfidentialDealVault.ZKVerifierNotSet.selector);
        vault.claimWithZKProof(bytes32(0), 0, bytes32(0), bytes32(0), stealthOut, 1, hex"", publicInputs);
    }

    // ---------------------------------------------------------------- B. dealId namespacing

    function test_CreateAndFundDeal_RejectsSquattedDealId() public {
        bytes32 victimDealId = _dealId(originator, DEAL_SALT);
        bytes32[] memory commitments = new bytes32[](1);
        commitments[0] = keccak256("attacker-commitment");
        uint8[] memory thresholds = new uint8[](1);
        thresholds[0] = 1;

        vm.startPrank(attacker);
        qusdc.approve(address(vault), LEG0_AMOUNT);
        vm.expectRevert(IConfidentialDealVault.InvalidDealId.selector);
        vault.createAndFundDeal(
            victimDealId, DEAL_SALT, DEAL_ROOT, LEG0_AMOUNT, uint64(block.timestamp + 1 days), commitments, thresholds
        );
        vm.stopPrank();
    }

    function test_CreateAndFundDeal_RejectsRightDealIdWithWrongSalt() public {
        bytes32 dealId = _dealId(originator, DEAL_SALT);
        bytes32[] memory commitments = new bytes32[](1);
        commitments[0] = keccak256("wrong-salt-commitment");
        uint8[] memory thresholds = new uint8[](1);
        thresholds[0] = 1;

        vm.startPrank(originator);
        qusdc.approve(address(vault), LEG0_AMOUNT);
        vm.expectRevert(IConfidentialDealVault.InvalidDealId.selector);
        vault.createAndFundDeal(
            dealId, keccak256("not-the-salt"), DEAL_ROOT, LEG0_AMOUNT, uint64(block.timestamp + 1 days), commitments, thresholds
        );
        vm.stopPrank();
    }

    function test_CreateAndFundDeal_AcceptsDerivedDealId() public {
        (bytes32 dealId,) = _createDeal();
        assertEq(vault.getDeal(dealId).originator, originator);
        assertEq(dealId, _dealId(originator, DEAL_SALT));
    }

    function testFuzz_DealIdIsFieldElementBoundToCreator(address creator, bytes32 salt) public {
        bytes32 id = vault.computeDealId(creator, salt);
        assertLt(uint256(id), FIELD);
        assertEq(id, _dealId(creator, salt));
    }

    // ---------------------------------------------------------------- C. approvals track live mandates

    function test_RevokedApprover_DropsCountAndClaimWaitsForReplacement() public {
        (bytes32 dealId, uint64 expiresAt) = _createDeal();

        vm.startPrank(originator);
        vault.grantMandate(dealId, freight, 1 << 1, LEG1_AMOUNT, expiresAt);
        vault.grantMandate(dealId, qaInspector, 1 << 1, LEG1_AMOUNT, expiresAt);
        vm.stopPrank();

        bytes32 d = _claimDigest(dealId, 1, freight, LEG1_AMOUNT, SALT_1);
        _approveDigest(freight, dealId, 1, d);
        _approveDigest(qaInspector, dealId, 1, d);
        assertEq(vault.getTransferApprovalCount(dealId, 1, d), 2);

        vm.prank(originator);
        vault.revokeMandate(dealId, qaInspector);
        assertEq(vault.getTransferApprovalCount(dealId, 1, d), 1);

        vm.prank(freight);
        vm.expectRevert(IConfidentialDealVault.InsufficientApprovals.selector);
        vault.claimToStealth(dealId, 1, freight, LEG1_AMOUNT, SALT_1);

        vm.prank(originator);
        vault.grantMandate(dealId, inspectorReplacement, 1 << 1, LEG1_AMOUNT, expiresAt);
        _approveDigest(inspectorReplacement, dealId, 1, d);
        assertEq(vault.getTransferApprovalCount(dealId, 1, d), 2);

        vm.prank(freight);
        vault.claimToStealth(dealId, 1, freight, LEG1_AMOUNT, SALT_1);
        assertEq(qusdc.balanceOf(freight), LEG1_AMOUNT);
    }

    function test_RegrantAfterRevoke_DoesNotRestorePriorApproval() public {
        (bytes32 dealId, uint64 expiresAt) = _createDeal();

        vm.startPrank(originator);
        vault.grantMandate(dealId, freight, 1 << 1, LEG1_AMOUNT, expiresAt);
        vault.grantMandate(dealId, qaInspector, 1 << 1, LEG1_AMOUNT, expiresAt);
        vm.stopPrank();

        bytes32 d = _claimDigest(dealId, 1, freight, LEG1_AMOUNT, SALT_1);
        _approveDigest(freight, dealId, 1, d);
        _approveDigest(qaInspector, dealId, 1, d);

        vm.prank(originator);
        vault.revokeMandate(dealId, qaInspector);
        vm.prank(originator);
        vault.grantMandate(dealId, qaInspector, 1 << 1, LEG1_AMOUNT, expiresAt);

        // The approval given before the revocation must not count again.
        assertEq(vault.getTransferApprovalCount(dealId, 1, d), 1);

        vm.prank(freight);
        vm.expectRevert(IConfidentialDealVault.InsufficientApprovals.selector);
        vault.claimToStealth(dealId, 1, freight, LEG1_AMOUNT, SALT_1);

        // Re-approval is required and is accepted (not a duplicate).
        _approveDigest(qaInspector, dealId, 1, d);
        assertEq(vault.getTransferApprovalCount(dealId, 1, d), 2);
    }

    function test_ExpiredApproval_StopsCounting() public {
        (bytes32 dealId, uint64 expiresAt) = _createDeal();
        uint64 inspectorExpiry = uint64(block.timestamp + 1 days);

        vm.startPrank(originator);
        vault.grantMandate(dealId, freight, 1 << 1, LEG1_AMOUNT, expiresAt);
        vault.grantMandate(dealId, qaInspector, 1 << 1, LEG1_AMOUNT, inspectorExpiry);
        vm.stopPrank();

        bytes32 d = _claimDigest(dealId, 1, freight, LEG1_AMOUNT, SALT_1);
        _approveDigest(freight, dealId, 1, d);
        _approveDigest(qaInspector, dealId, 1, d);
        assertEq(vault.getTransferApprovalCount(dealId, 1, d), 2);

        vm.warp(inspectorExpiry + 1);
        assertEq(vault.getTransferApprovalCount(dealId, 1, d), 1);

        vm.prank(freight);
        vm.expectRevert(IConfidentialDealVault.InsufficientApprovals.selector);
        vault.claimToStealth(dealId, 1, freight, LEG1_AMOUNT, SALT_1);
    }

    function test_ExpiredApproval_NotRestoredByRegrant() public {
        (bytes32 dealId, uint64 expiresAt) = _createDeal();
        uint64 inspectorExpiry = uint64(block.timestamp + 1 days);

        vm.startPrank(originator);
        vault.grantMandate(dealId, freight, 1 << 1, LEG1_AMOUNT, expiresAt);
        vault.grantMandate(dealId, qaInspector, 1 << 1, LEG1_AMOUNT, inspectorExpiry);
        vm.stopPrank();

        bytes32 d = _claimDigest(dealId, 1, freight, LEG1_AMOUNT, SALT_1);
        _approveDigest(freight, dealId, 1, d);
        _approveDigest(qaInspector, dealId, 1, d);

        vm.warp(inspectorExpiry + 1);
        vm.prank(originator);
        // vm.getBlockTimestamp, not block.timestamp: via-ir can re-read TIMESTAMP after vm.warp.
        vault.grantMandate(dealId, qaInspector, 1 << 1, LEG1_AMOUNT, uint64(vm.getBlockTimestamp() + 1 days));

        assertEq(vault.getTransferApprovalCount(dealId, 1, d), 1);
    }

    function test_CapChangeOnLiveMandate_KeepsApprovalValid() public {
        (bytes32 dealId, uint64 expiresAt) = _createDeal();

        vm.prank(originator);
        vault.grantMandate(dealId, supplier, 1 << 0, LEG0_AMOUNT - 1e6, expiresAt);

        bytes32 d = _claimDigest(dealId, 0, stealthOut, LEG0_AMOUNT, SALT_0);
        _approveDigest(supplier, dealId, 0, d);

        vm.prank(originator);
        vault.grantMandate(dealId, supplier, 1 << 0, LEG0_AMOUNT, expiresAt);
        assertEq(vault.getTransferApprovalCount(dealId, 0, d), 1);

        vm.prank(supplier);
        vault.claimToStealth(dealId, 0, stealthOut, LEG0_AMOUNT, SALT_0);
        assertEq(qusdc.balanceOf(stealthOut), LEG0_AMOUNT);
    }

    function test_ApproveTransfer_RevertsOnSeventeenthDistinctSigner() public {
        (bytes32 dealId, uint64 expiresAt) = _createDeal();
        bytes32 d = _claimDigest(dealId, 1, freight, LEG1_AMOUNT, SALT_1);

        for (uint256 i = 0; i < 17; ++i) {
            address signer = makeAddr(string.concat("signer", vm.toString(i)));
            vm.prank(originator);
            vault.grantMandate(dealId, signer, 1 << 1, LEG1_AMOUNT, expiresAt);

            if (i < 16) {
                _approveDigest(signer, dealId, 1, d);
            } else {
                vm.prank(signer);
                vm.expectRevert(IConfidentialDealVault.TooManyLegSigners.selector);
                vault.approveTransfer(dealId, 1, d);
            }
        }
        assertEq(vault.getTransferApprovalCount(dealId, 1, d), 16);
    }
}
