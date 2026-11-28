// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {MockQUSDC} from "../src/mocks/MockQUSDC.sol";
import {ConfidentialDealVault} from "../src/ConfidentialDealVault.sol";
import {IConfidentialDealVault} from "../src/interfaces/IConfidentialDealVault.sol";
import {DealVaultHandler} from "./handlers/DealVaultHandler.sol";

contract ConfidentialDealVaultInvariantTest is StdInvariant, Test {
    MockQUSDC internal qusdc;
    ConfidentialDealVault internal vault;
    DealVaultHandler internal handler;

    function setUp() public {
        qusdc = new MockQUSDC();
        vault = new ConfidentialDealVault(address(qusdc), address(0), address(0));
        handler = new DealVaultHandler(qusdc, vault);
        targetContract(address(handler));
    }

    /// @notice INV-1: Vault QUSDC balance always equals totalDeposited - totalWithdrawn and >= sum of remainingBalances.
    function invariant_ValueConservation() public view {
        uint256 vaultBal = qusdc.balanceOf(address(vault));
        assertEq(vaultBal, handler.ghostTotalDeposited() - handler.ghostTotalWithdrawn());

        uint256 count = handler.dealCount();
        uint256 sumRemaining = 0;
        for (uint256 i = 0; i < count; ++i) {
            bytes32 dealId = handler.dealIds(i);
            IConfidentialDealVault.Deal memory d = vault.getDeal(dealId);
            assertLe(d.remainingBalance, d.totalFunded);
            sumRemaining += d.remainingBalance;
        }
        assertGe(vaultBal, sumRemaining);
    }

    /// @notice INV-2: No nullifier can ever be spent more than once.
    function invariant_NullifierNeverDoubleSpent() public view {
        assertEq(handler.ghostDoubleSpendSuccesses(), 0);
    }

    /// @notice INV-3: No revoked mandate can ever settle a note.
    function invariant_RevokedMandateNeverSettles() public view {
        assertEq(handler.ghostRevokedSettlements(), 0);
    }
}
