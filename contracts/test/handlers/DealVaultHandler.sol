// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MockQUSDC} from "../../src/mocks/MockQUSDC.sol";
import {ConfidentialDealVault} from "../../src/ConfidentialDealVault.sol";
import {IConfidentialDealVault} from "../../src/interfaces/IConfidentialDealVault.sol";

/// @title DealVaultHandler
/// @notice Stateful fuzzing handler exercising bounded valid & adversarial actions on ConfidentialDealVault.
contract DealVaultHandler is Test {
    MockQUSDC public immutable qusdc;
    ConfidentialDealVault public immutable vault;

    address[] public actors;
    bytes32[] public dealIds;
    mapping(bytes32 => address) public dealOriginator;
    mapping(bytes32 => uint256) public dealLegAmount0;
    mapping(bytes32 => bytes32) public dealSalt0;
    mapping(bytes32 => address) public dealStealth0;
    mapping(bytes32 => bool) public dealNote0Active;

    uint256 public ghostTotalDeposited;
    uint256 public ghostTotalWithdrawn;
    uint256 public ghostNonce;
    uint256 public ghostDoubleSpendSuccesses;
    uint256 public ghostRevokedSettlements;

    constructor(MockQUSDC _qusdc, ConfidentialDealVault _vault) {
        qusdc = _qusdc;
        vault = _vault;
        actors.push(makeAddr("actor0"));
        actors.push(makeAddr("actor1"));
        actors.push(makeAddr("actor2"));
        for (uint256 i = 0; i < actors.length; ++i) {
            qusdc.mint(actors[i], 10_000_000 * 1e6);
        }
    }

    function fundDeal(uint256 actorSeed, uint256 amountSeed) external {
        address orig = actors[actorSeed % actors.length];
        uint256 amount = bound(amountSeed, 1 * 1e6, 50_000 * 1e6);
        uint256 nonce = ++ghostNonce;
        bytes32 dealSalt = keccak256(abi.encode("INV-DEAL-SALT", nonce));
        bytes32 dealId = bytes32(uint256(keccak256(abi.encode(orig, dealSalt))) >> 3);
        bytes32 dealRoot = keccak256(abi.encode("ROOT", dealId));
        bytes32 salt = keccak256(abi.encode("SALT", ghostNonce));
        address stealth = makeAddr(string(abi.encodePacked("stealth", ghostNonce)));
        uint64 expiresAt = uint64(block.timestamp + 3 days);

        bytes32[] memory commitments = new bytes32[](1);
        commitments[0] = keccak256(abi.encode(dealId, uint8(0), stealth, amount, salt));
        uint8[] memory thresholds = new uint8[](1);
        thresholds[0] = 1;

        vm.startPrank(orig);
        qusdc.approve(address(vault), amount);
        vault.createAndFundDeal(dealId, dealSalt, dealRoot, amount, expiresAt, commitments, thresholds);
        vm.stopPrank();

        dealIds.push(dealId);
        dealOriginator[dealId] = orig;
        dealLegAmount0[dealId] = amount;
        dealSalt0[dealId] = salt;
        dealStealth0[dealId] = stealth;
        dealNote0Active[dealId] = true;
        ghostTotalDeposited += amount;
    }

    function grantAndApprove(uint256 dealSeed, uint256 actorSeed) external {
        if (dealIds.length == 0) return;
        bytes32 dealId = dealIds[dealSeed % dealIds.length];
        IConfidentialDealVault.Deal memory d = vault.getDeal(dealId);
        if (d.cancelled || block.timestamp >= d.expiresAt) return;

        address actor = actors[actorSeed % actors.length];
        vm.prank(d.originator);
        try vault.grantMandate(dealId, actor, 1, d.totalFunded, d.expiresAt) {} catch { return; }

        // Approve the exact claim that claimToStealth will execute for this deal's note.
        address stealth = dealStealth0[dealId];
        uint256 amount = dealLegAmount0[dealId];
        bytes32 c = keccak256(abi.encode(dealId, uint8(0), stealth, amount, dealSalt0[dealId]));
        bytes32 digest = vault.claimApprovalDigest(dealId, 0, c, keccak256(abi.encode(c, stealth)), stealth, amount);
        vm.prank(actor);
        try vault.approveTransfer(dealId, 0, digest) {} catch {}
    }

    function revokeMandate(uint256 dealSeed, uint256 actorSeed) external {
        if (dealIds.length == 0) return;
        bytes32 dealId = dealIds[dealSeed % dealIds.length];
        IConfidentialDealVault.Deal memory d = vault.getDeal(dealId);
        if (d.cancelled) return;

        address actor = actors[actorSeed % actors.length];
        vm.prank(d.originator);
        try vault.revokeMandate(dealId, actor) {} catch {}
    }

    function claimToStealth(uint256 dealSeed, uint256 actorSeed) external {
        if (dealIds.length == 0) return;
        bytes32 dealId = dealIds[dealSeed % dealIds.length];
        address actor = actors[actorSeed % actors.length];
        uint256 amount = dealLegAmount0[dealId];
        bytes32 salt = dealSalt0[dealId];
        address stealth = dealStealth0[dealId];

        bytes32 c = keccak256(abi.encode(dealId, uint8(0), stealth, amount, salt));
        bytes32 nullifier = keccak256(abi.encode(c, stealth));
        bool wasSpent = vault.isNullifierSpent(nullifier);
        bool wasRevoked = vault.getMandate(dealId, actor).revoked;

        vm.prank(actor);
        try vault.claimToStealth(dealId, 0, stealth, amount, salt) {
            if (wasSpent) ghostDoubleSpendSuccesses++;
            if (wasRevoked) ghostRevokedSettlements++;
            dealNote0Active[dealId] = false;
            ghostTotalWithdrawn += amount;
        } catch {}
    }

    function refundExpired(uint256 dealSeed) external {
        if (dealIds.length == 0) return;
        bytes32 dealId = dealIds[dealSeed % dealIds.length];
        IConfidentialDealVault.Deal memory d = vault.getDeal(dealId);
        if (d.cancelled || d.remainingBalance == 0) return;

        vm.prank(d.originator);
        try vault.refundExpiredDeal(dealId) {
            ghostTotalWithdrawn += d.remainingBalance;
        } catch {}
    }

    function warpTime(uint256 deltaSeed) external {
        uint256 delta = bound(deltaSeed, 1, 5 days);
        vm.warp(block.timestamp + delta);
    }

    function dealCount() external view returns (uint256) {
        return dealIds.length;
    }
}
