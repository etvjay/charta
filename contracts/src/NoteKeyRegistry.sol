// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title NoteKeyRegistry
/// @notice Maps a note public key to the wallet that published it. A publish must be signed by the note
///         private key over a digest that names this chain, this registry, and the publishing wallet, so no
///         one can publish a key for someone else. There is no owner and no upgrade path.
contract NoteKeyRegistry {
    /// @dev Opens the signed digest. Keep it in step with ui/src/transfers/registry.ts.
    string public constant PUBLISH_DOMAIN = "Charta note key registry v1";

    error InvalidSignature();

    event NoteKeyPublished(address indexed wallet, bytes publicKey);

    /// @dev Compressed note key (33 bytes) for each wallet that has published one.
    mapping(address => bytes) private _keyOf;
    /// @dev Wallet for each compressed note key, keyed by the key's hash.
    mapping(bytes32 => address) private _walletOf;

    /// @notice Publishes the note key for msg.sender. The note key must sign the registry digest.
    /// @param x X coordinate of the note public key.
    /// @param y Y coordinate of the note public key.
    /// @param v Recovery id of the note key signature (27 or 28).
    /// @param r R of the note key signature.
    /// @param s S of the note key signature.
    function publish(bytes32 x, bytes32 y, uint8 v, bytes32 r, bytes32 s) external {
        bytes32 digest = keccak256(abi.encodePacked(PUBLISH_DOMAIN, block.chainid, address(this), msg.sender));
        address keyAddress = address(uint160(uint256(keccak256(abi.encodePacked(x, y)))));
        address signer = ecrecover(digest, v, r, s);
        if (signer == address(0) || signer != keyAddress) revert InvalidSignature();

        bytes memory compressed = abi.encodePacked(uint8(uint256(y) % 2 == 0 ? 0x02 : 0x03), x);
        bytes32 keyHash = keccak256(compressed);

        // The wallet's old key no longer maps to this wallet.
        bytes memory oldKey = _keyOf[msg.sender];
        if (oldKey.length != 0) delete _walletOf[keccak256(oldKey)];

        // The new key's old wallet no longer has this key.
        address oldWallet = _walletOf[keyHash];
        if (oldWallet != address(0) && oldWallet != msg.sender) delete _keyOf[oldWallet];

        _keyOf[msg.sender] = compressed;
        _walletOf[keyHash] = msg.sender;
        emit NoteKeyPublished(msg.sender, compressed);
    }

    /// @notice Returns the wallet that published a compressed note key, or the zero address.
    function walletOf(bytes calldata publicKey) external view returns (address) {
        if (publicKey.length != 33) return address(0);
        return _walletOf[keccak256(publicKey)];
    }

    /// @notice Returns the compressed note key a wallet published, or empty bytes.
    function noteKeyOf(address wallet) external view returns (bytes memory) {
        return _keyOf[wallet];
    }
}
