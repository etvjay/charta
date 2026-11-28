// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {ConfidentialDealVault} from "../src/ConfidentialDealVault.sol";
import {MockQUSDC} from "../src/mocks/MockQUSDC.sol";
import {DealClaimPlonkVerifier} from "../src/verifiers/DealClaimPlonkVerifier.sol";
import {ZKDealVerifierAdapter} from "../src/verifiers/ZKDealVerifierAdapter.sol";
import {JoinSplitPlonkVerifier} from "../src/verifiers/JoinSplitPlonkVerifier.sol";
import {JoinSplitVerifierAdapter} from "../src/verifiers/JoinSplitVerifierAdapter.sol";

/// @title DeployQIE
/// @notice Deploys ConfidentialDealVault with its PLONK verifiers (deal claim and JoinSplit) and adapters.
///         The verifier addresses are immutable constructor arguments. There is no admin to swap them.
///         Targets QIE Mainnet (1990) with official QUSDC, or Testnet (1983) with MockQUSDC.
contract DeployQIE is Script {
    address public constant MAINNET_QUSDC = 0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5;

    function run()
        external
        returns (address vaultAddr, address tokenAddr, address adapterAddr, address jsAdapterAddr)
    {
        vm.startBroadcast();

        if (block.chainid == 1990) {
            tokenAddr = MAINNET_QUSDC;
        } else if (block.chainid == 1983) {
            MockQUSDC mock = new MockQUSDC();
            tokenAddr = address(mock);
            console2.log("Deployed MockQUSDC (Testnet/Local Only):", tokenAddr);
        } else {
            revert("DeployQIE: unsupported chain");
        }

        DealClaimPlonkVerifier dealClaimPlonk = new DealClaimPlonkVerifier();
        ZKDealVerifierAdapter adapter = new ZKDealVerifierAdapter(address(dealClaimPlonk));
        JoinSplitPlonkVerifier joinSplitPlonk = new JoinSplitPlonkVerifier();
        JoinSplitVerifierAdapter jsAdapter = new JoinSplitVerifierAdapter(address(joinSplitPlonk));

        ConfidentialDealVault vault = new ConfidentialDealVault(tokenAddr, address(adapter), address(jsAdapter));

        vaultAddr = address(vault);
        adapterAddr = address(adapter);
        jsAdapterAddr = address(jsAdapter);

        console2.log("Deployed ConfidentialDealVault:", vaultAddr);
        console2.log("Deployed DealClaimPlonkVerifier:", address(dealClaimPlonk));
        console2.log("Deployed ZKDealVerifierAdapter:", adapterAddr);
        console2.log("Deployed JoinSplitPlonkVerifier:", address(joinSplitPlonk));
        console2.log("Deployed JoinSplitVerifierAdapter:", jsAdapterAddr);
        console2.log("Chain ID:", block.chainid);

        vm.stopBroadcast();
    }
}
