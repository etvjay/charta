// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {NoteKeyRegistry} from "../src/NoteKeyRegistry.sol";

/// @title DeployNoteKeyRegistry
/// @notice Deploys NoteKeyRegistry, which takes no constructor arguments and has no owner.
///         Runs on QIE Testnet (1983) and QIE Mainnet (1990) only.
contract DeployNoteKeyRegistry is Script {
    function run() external returns (address registryAddr) {
        if (block.chainid != 1983 && block.chainid != 1990) revert("DeployNoteKeyRegistry: unsupported chain");

        vm.startBroadcast();
        NoteKeyRegistry registry = new NoteKeyRegistry();
        vm.stopBroadcast();

        registryAddr = address(registry);
        console2.log("Deployed NoteKeyRegistry:", registryAddr);
        console2.log("Chain ID:", block.chainid);
    }
}
