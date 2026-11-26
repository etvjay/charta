// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MockQUSDC} from "../src/mocks/MockQUSDC.sol";
import {IConfidentialDealVault} from "../src/interfaces/IConfidentialDealVault.sol";
import {ConfidentialDealVault} from "../src/ConfidentialDealVault.sol";

contract ConfidentialDealVaultTest is Test {
    MockQUSDC internal qusdc;
    ConfidentialDealVault internal vault;

    address internal originator = makeAddr("originator");
    address internal supplier = makeAddr("supplier");
    address internal freight = makeAddr("freight");

    bytes32 internal constant DEAL_ID = keccak256("DEAL-2026-001");
    bytes32 internal constant DEAL_ROOT = keccak256("MERKLE-ROOT-001");

    function setUp() public {
        qusdc = new MockQUSDC();
        vault = new ConfidentialDealVault(address(qusdc));
        qusdc.mint(originator, 100_000 * 1e6); // 100,000 QUSDC (6 decimals)
    }

    function test_CreateAndFundDeal_StoresRootCommitmentsAndTransfersQUSDC() public {
        uint256 totalAmount = 15_000 * 1e6; // 15,000 QUSDC
        uint64 expiresAt = uint64(block.timestamp + 7 days);

        bytes32[] memory commitments = new bytes32[](2);
        commitments[0] = keccak256("leg-0-commitment");
        commitments[1] = keccak256("leg-1-commitment");

        uint8[] memory thresholds = new uint8[](2);
        thresholds[0] = 1;
        thresholds[1] = 2;

        vm.startPrank(originator);
        qusdc.approve(address(vault), totalAmount);

        vm.expectEmit(true, true, false, true);
        emit IConfidentialDealVault.DealFunded(DEAL_ID, originator, DEAL_ROOT, totalAmount, 2, expiresAt);

        vault.createAndFundDeal(DEAL_ID, DEAL_ROOT, totalAmount, expiresAt, commitments, thresholds);
        vm.stopPrank();

        assertEq(qusdc.decimals(), 6);
        assertEq(qusdc.balanceOf(address(vault)), totalAmount);

        IConfidentialDealVault.Deal memory deal = vault.getDeal(DEAL_ID);
        assertEq(deal.originator, originator);
        assertEq(deal.dealRoot, DEAL_ROOT);
        assertEq(deal.totalFunded, totalAmount);
        assertEq(deal.remainingBalance, totalAmount);
        assertEq(deal.expiresAt, expiresAt);
        assertEq(deal.legCount, 2);
        assertFalse(deal.cancelled);

        assertTrue(vault.isCommitmentActive(DEAL_ID, commitments[0]));
        assertTrue(vault.isCommitmentActive(DEAL_ID, commitments[1]));
        assertEq(vault.getLegThreshold(DEAL_ID, 0), 1);
        assertEq(vault.getLegThreshold(DEAL_ID, 1), 2);
    }

    function test_CreateAndFundDeal_RevertsOnZeroAmountOrEmptyCommitments() public {
        uint64 expiresAt = uint64(block.timestamp + 7 days);
        bytes32[] memory emptyCommitments = new bytes32[](0);
        uint8[] memory emptyThresholds = new uint8[](0);

        vm.startPrank(originator);
        vm.expectRevert(IConfidentialDealVault.InvalidAmount.selector);
        vault.createAndFundDeal(DEAL_ID, DEAL_ROOT, 0, expiresAt, emptyCommitments, emptyThresholds);

        vm.expectRevert(IConfidentialDealVault.InvalidCommitments.selector);
        vault.createAndFundDeal(DEAL_ID, DEAL_ROOT, 1_000 * 1e6, expiresAt, emptyCommitments, emptyThresholds);
        vm.stopPrank();
    }

    function test_CreateAndFundDeal_RevertsOnDuplicateDealId() public {
        uint256 totalAmount = 1_000 * 1e6;
        uint64 expiresAt = uint64(block.timestamp + 7 days);

        bytes32[] memory commitments = new bytes32[](1);
        commitments[0] = keccak256("leg-0");
        uint8[] memory thresholds = new uint8[](1);
        thresholds[0] = 1;

        vm.startPrank(originator);
        qusdc.approve(address(vault), totalAmount * 2);
        vault.createAndFundDeal(DEAL_ID, DEAL_ROOT, totalAmount, expiresAt, commitments, thresholds);

        vm.expectRevert(IConfidentialDealVault.DealAlreadyExists.selector);
        vault.createAndFundDeal(DEAL_ID, DEAL_ROOT, totalAmount, expiresAt, commitments, thresholds);
        vm.stopPrank();
    }
}
