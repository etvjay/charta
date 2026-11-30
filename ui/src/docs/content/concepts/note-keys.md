# Note keys and the registry

The Transfers page sends confidential notes between wallets. To do that, both sides need a key pair that only they hold. A note key is that pair, and the note key registry is the on-chain directory that maps a note key to the wallet that published it.

## Why a note key

A note is encrypted to the recipient's public key. The recipient decrypts it in the browser with the matching private key. The private key never leaves the browser and is never sent to the API, so the operator of the API cannot read the note.

The sender needs one thing before it can send: the recipient's public key. Exchanging wallet addresses by hand works, but it does not scale and it invites mistakes. A note key gives the sender something to share that is not the wallet address, and the registry turns it back into a wallet address on chain.

## The registry

The registry is a small contract with one mapping and no owner. There is no upgrade path and no administrator.

| Function | What it does |
|---|---|
| `publish(x, y, v, r, s)` | Publishes the caller's note key, if the note key signed the registry digest. |
| `walletOf(publicKey)` | The wallet that published a compressed note key, or the zero address. |
| `noteKeyOf(wallet)` | The note key a wallet published, or empty bytes. |

Deployed addresses:

| Network | Registry |
|---|---|
| QIE Testnet 1983 | `0xCDb3519c7644Cd5B07e21391C1E73547a5ba41D6` |
| QIE Mainnet 1990 | `0xCF2ef4cCf3Cf788EfaA30222Cbc2D0Bec14d9a00` |

The digest that the note key signs is `keccak256(abi.encodePacked("Charta note key registry v1", chainid, registry, msg.sender))`. It names the chain, the registry and the publishing wallet, so a signature made for one network or one registry cannot be replayed on another, and nobody can publish a key for somebody else's wallet.

Publishing emits `NoteKeyPublished(wallet, publicKey)`. The mapping is readable by anyone, so a published note key identifies its owner. See [What is public](/docs/concepts/public-vs-private) for the full list.

## Sending by note key

The flow on the Transfers page:

1. The recipient creates a note key in the browser and publishes it to the registry. The publish is a transaction from the recipient's own wallet, signed by the wallet and by the note key.
2. The recipient shares the note key with the sender, over any channel.
3. The sender pastes the note key into the recipient field. The app looks the key up in the registry and shows the wallet it resolves to, so the sender can check who they are sending to.
4. The sender grants that wallet a mandate on the leg, approves the exact transfer, and the note is sent. The note is encrypted to the recipient's note key, and the change note is encrypted to the sender's own note key.
5. The recipient claims. The note is opened in the browser with the recipient's note key, and only then is the claim offered.

A card, a raw address, or a key nobody published is refused before anything is signed.

## What the registry does not hide

The registry is a directory, not a privacy layer. It says which wallet owns which note key, and it says so publicly. What it removes is the need to pass wallet addresses around by hand.

The note itself stays encrypted. A sender's JoinSplit output note appears on chain as a commitment and ciphertext, so a chain observer sees that a note was created and to whom it was addressed, not the amount.

## When the published key and the wallet disagree

A note key is derived from a signature, so the same wallet normally always derives the same key. If the key a wallet derives now differs from the key published for it in the registry, the app holds its claims and says so.

The reason is concrete. A note sent to a wallet was encrypted to that wallet's published key, because the sender looked the key up in the registry and used it. A wallet whose current key differs from the published one cannot open that note, so it cannot produce the commitment and nullifier a claim needs. Offering a claim that could not work would be worse than holding it.

Publishing over a different key asks for a confirmation first, because notes sent to the old key stay unreadable once the new key replaces it.

The registry contract itself enforces no such rule. It has no owner and no upgrade path, and it only maps keys to wallets. The check is the app's, and it is there to stop a claim that could not work.

