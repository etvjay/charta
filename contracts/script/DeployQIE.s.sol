// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {ConfidentialDealVault} from "../src/ConfidentialDealVault.sol";
import {MockQUSDC} from "../src/mocks/MockQUSDC.sol";
import {Groth16Verifier} from "../src/verifiers/Groth16DealVerifier.sol";
import {ZKDealVerifierAdapter} from "../src/verifiers/ZKDealVerifierAdapter.sol";
import {JoinSplitGroth16Verifier} from "../src/verifiers/JoinSplitVerifier.sol";
import {JoinSplitVerifierAdapter} from "../src/verifiers/JoinSplitVerifierAdapter.sol";

/// @title DeployQIE
/// @notice Deploys ConfidentialDealVault + Groth16Verifier + ZKDealVerifierAdapter + JoinSplitVerifier
///         to QIE Mainnet (1990) using official QUSDC, or Testnet (1983) using MockQUSDC.
contract DeployQIE is Script {
    address public constant MAINNET_QUSDC = 0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5;

    function run()
        external
        returns (address vaultAddr, address tokenAddr, address adapterAddr, address jsAdapterAddr)
    {
        vm.startBroadcast();

        if (block.chainid == 1990) {
            tokenAddr = MAINNET_QUSDC;
        } else {
            MockQUSDC mock = new MockQUSDC();
            tokenAddr = address(mock);
            console2.log("Deployed MockQUSDC (Testnet/Local Only):", tokenAddr);
        }

        ConfidentialDealVault vault = new ConfidentialDealVault(tokenAddr);
        Groth16Verifier groth16 = new Groth16Verifier();
        ZKDealVerifierAdapter adapter = new ZKDealVerifierAdapter(address(groth16));
        JoinSplitGroth16Verifier jsGroth16 = new JoinSplitGroth16Verifier();
        JoinSplitVerifierAdapter jsAdapter = new JoinSplitVerifierAdapter(address(jsGroth16));

        vault.setZKVerifier(address(adapter));
        vault.setJoinSplitVerifier(address(jsAdapter));

        vaultAddr = address(vault);
        adapterAddr = address(adapter);
        jsAdapterAddr = address(jsAdapter);

        console2.log("Deployed ConfidentialDealVault:", vaultAddr);
        console2.log("Deployed Groth16Verifier:", address(groth16));
        console2.log("Deployed ZKDealVerifierAdapter:", adapterAddr);
        console2.log("Deployed JoinSplitGroth16Verifier:", address(jsGroth16));
        console2.log("Deployed JoinSplitVerifierAdapter:", jsAdapterAddr);
        console2.log("Chain ID:", block.chainid);

        vm.stopBroadcast();
    }
}
