// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {NoteKeyRegistry} from "../src/NoteKeyRegistry.sol";

/// @notice A note key signs a digest that names the chain, the registry, and the publishing wallet.
///         The vector constants are computed outside Solidity: the digest by hand-packing the bytes and
///         hashing them, the signature by ethers SigningKey. ui/src/transfers/registry.test.ts uses the
///         same key, wallet, registry address, chain id, and vector.
contract NoteKeyRegistryTest is Test {
    event NoteKeyPublished(address indexed wallet, bytes publicKey);

    // Test keys only. Neither key holds funds.
    uint256 internal constant NOTE_PK = 0x1111111111111111111111111111111111111111111111111111111111111111;
    uint256 internal constant OTHER_PK = 0x2222222222222222222222222222222222222222222222222222222222222222;
    address internal constant WALLET = 0x00000000000000000000000000000000000A11cE;
    address internal constant OTHER_WALLET = 0x0000000000000000000000000000000000000B0b;
    address internal constant REGISTRY_ADDRESS = 0x0000000000000000000000000000000000001983;
    address internal constant OTHER_REGISTRY = 0x000000000000000000000000000000000000bEEF;
    uint256 internal constant CHAIN_ID = 1983;

    bytes32 internal constant VECTOR_DIGEST = 0x41fd14a682ae960c354d3114accd00ef2ab50cd80503571a17a520603cd56e7a;
    bytes32 internal constant NOTE_X = 0x4f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa;
    bytes32 internal constant NOTE_Y = 0x385b6b1b8ead809ca67454d9683fcf2ba03456d6fe2c4abe2b07f0fbdbb2f1c1;
    uint8 internal constant VECTOR_V = 27;
    bytes32 internal constant VECTOR_R = 0x9ce436cdb744825cc2a2b5f70aaf20b20da8dd58a8104773f5275dd5dcdb6826;
    bytes32 internal constant VECTOR_S = 0x6336648229c87e5f4644dca4ca305ea5ba752862700521afb769ab0e15b39337;

    bytes32 internal constant OTHER_X = 0x466d7fcae563e5cb09a0d1870bb580344804617879a14949cf22285f1bae3f27;
    bytes32 internal constant OTHER_Y = 0x6728176c3c6431f8eeda4538dc37c865e2784f3a9e77d044f33e407797e1278a;

    NoteKeyRegistry internal registry;

    function setUp() public {
        vm.chainId(CHAIN_ID);
        vm.etch(REGISTRY_ADDRESS, type(NoteKeyRegistry).runtimeCode);
        registry = NoteKeyRegistry(REGISTRY_ADDRESS);
    }

    function _digest(address wallet) internal view returns (bytes32) {
        return keccak256(abi.encodePacked("Charta note key registry v1", block.chainid, address(registry), wallet));
    }

    function _publish(address wallet, uint256 pk) internal {
        VmSafe.Wallet memory key = vm.createWallet(pk);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, _digest(wallet));
        vm.prank(wallet);
        registry.publish(bytes32(key.publicKeyX), bytes32(key.publicKeyY), v, r, s);
    }

    function test_VectorMatchesIndependentDigestAndSignature() public {
        VmSafe.Wallet memory key = vm.createWallet(NOTE_PK);
        assertEq(key.publicKeyX, uint256(NOTE_X));
        assertEq(key.publicKeyY, uint256(NOTE_Y));
        assertEq(_digest(WALLET), VECTOR_DIGEST);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(NOTE_PK, VECTOR_DIGEST);
        assertEq(v, VECTOR_V);
        assertEq(r, VECTOR_R);
        assertEq(s, VECTOR_S);
        vm.prank(WALLET);
        registry.publish(NOTE_X, NOTE_Y, VECTOR_V, VECTOR_R, VECTOR_S);
        assertEq(registry.walletOf(abi.encodePacked(uint8(0x03), NOTE_X)), WALLET);
    }

    function test_PublishStoresTheCompressedKeyWhenYIsOdd() public {
        _publish(WALLET, NOTE_PK);
        bytes memory expected = abi.encodePacked(uint8(0x03), NOTE_X);
        assertEq(registry.noteKeyOf(WALLET), expected);
        assertEq(registry.walletOf(expected), WALLET);
    }

    function test_PublishStoresTheCompressedKeyWhenYIsEven() public {
        _publish(OTHER_WALLET, OTHER_PK);
        bytes memory expected = abi.encodePacked(uint8(0x02), OTHER_X);
        assertEq(registry.noteKeyOf(OTHER_WALLET), expected);
        assertEq(registry.walletOf(expected), OTHER_WALLET);
    }

    function test_RejectsASignatureFromAnotherKey() public {
        VmSafe.Wallet memory key = vm.createWallet(NOTE_PK);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(OTHER_PK, _digest(WALLET));
        vm.prank(WALLET);
        vm.expectRevert(NoteKeyRegistry.InvalidSignature.selector);
        registry.publish(bytes32(key.publicKeyX), bytes32(key.publicKeyY), v, r, s);
    }

    function test_RejectsASignatureMadeForAnotherWallet() public {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(NOTE_PK, _digest(OTHER_WALLET));
        vm.prank(WALLET);
        vm.expectRevert(NoteKeyRegistry.InvalidSignature.selector);
        registry.publish(NOTE_X, NOTE_Y, v, r, s);
    }

    function test_RejectsASignatureForAnotherChain() public {
        bytes32 otherChain = keccak256(abi.encodePacked("Charta note key registry v1", uint256(1), address(registry), WALLET));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(NOTE_PK, otherChain);
        vm.prank(WALLET);
        vm.expectRevert(NoteKeyRegistry.InvalidSignature.selector);
        registry.publish(NOTE_X, NOTE_Y, v, r, s);
    }

    function test_RejectsASignatureForAnotherRegistry() public {
        bytes32 otherRegistry = keccak256(abi.encodePacked("Charta note key registry v1", block.chainid, OTHER_REGISTRY, WALLET));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(NOTE_PK, otherRegistry);
        vm.prank(WALLET);
        vm.expectRevert(NoteKeyRegistry.InvalidSignature.selector);
        registry.publish(NOTE_X, NOTE_Y, v, r, s);
    }

    function test_RejectsAZeroROrSValue() public {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(NOTE_PK, _digest(WALLET));
        vm.prank(WALLET);
        vm.expectRevert(NoteKeyRegistry.InvalidSignature.selector);
        registry.publish(NOTE_X, NOTE_Y, v, bytes32(0), s);
        vm.prank(WALLET);
        vm.expectRevert(NoteKeyRegistry.InvalidSignature.selector);
        registry.publish(NOTE_X, NOTE_Y, v, r, bytes32(0));
    }

    function test_RejectsAVValueOtherThan27Or28() public {
        (, bytes32 r, bytes32 s) = vm.sign(NOTE_PK, _digest(WALLET));
        vm.prank(WALLET);
        vm.expectRevert(NoteKeyRegistry.InvalidSignature.selector);
        registry.publish(NOTE_X, NOTE_Y, 26, r, s);
    }

    function test_RepublishReplacesBothSides() public {
        _publish(WALLET, NOTE_PK);
        bytes memory firstKey = abi.encodePacked(uint8(0x03), NOTE_X);
        _publish(WALLET, OTHER_PK);
        bytes memory secondKey = abi.encodePacked(uint8(0x02), OTHER_X);
        assertEq(registry.noteKeyOf(WALLET), secondKey);
        assertEq(registry.walletOf(secondKey), WALLET);
        assertEq(registry.walletOf(firstKey), address(0));
    }

    function test_KeyMovingToAnotherWalletClearsTheOldWallet() public {
        _publish(WALLET, NOTE_PK);
        _publish(OTHER_WALLET, NOTE_PK);
        bytes memory key = abi.encodePacked(uint8(0x03), NOTE_X);
        assertEq(registry.walletOf(key), OTHER_WALLET);
        assertEq(registry.noteKeyOf(OTHER_WALLET), key);
        assertEq(registry.noteKeyOf(WALLET), bytes(""));
    }

    function test_LookupsReturnEmptyForUnknownInputs() public view {
        assertEq(registry.walletOf(new bytes(33)), address(0));
        assertEq(registry.noteKeyOf(WALLET), bytes(""));
    }

    function test_WalletOfOnlyAnswersFor33ByteKeys() public {
        _publish(WALLET, NOTE_PK);
        assertEq(registry.walletOf(abi.encodePacked(uint8(0x03), NOTE_X)), WALLET);
        assertEq(registry.walletOf(abi.encodePacked(NOTE_X)), address(0));
        assertEq(registry.walletOf(abi.encodePacked(uint8(0x03), NOTE_X, uint8(0))), address(0));
    }

    function test_PublishEmitsNoteKeyPublished() public {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(NOTE_PK, _digest(WALLET));
        bytes memory compressed = abi.encodePacked(uint8(0x03), NOTE_X);
        vm.expectEmit(true, false, false, true, address(registry));
        emit NoteKeyPublished(WALLET, compressed);
        vm.prank(WALLET);
        registry.publish(NOTE_X, NOTE_Y, v, r, s);
    }
}
