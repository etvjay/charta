import { Contract, ZeroAddress, getAddress, type Provider, type Signer } from "ethers";
import { FALLBACK_GAS, gasArgs, officialFit, preflight, sendWithGasFallback } from "../chain/preflight";
import { withReadRetry, type ReadNetwork, type ReadRetryOptions } from "../chain/readRpc";
import type { ChainConfig } from "../chain/vault";
import { signRegistryPublish, type NoteKey } from "./noteKey";

/** The NoteKeyRegistry functions the app calls. Keep in step with contracts/src/NoteKeyRegistry.sol. */
export const REGISTRY_ABI = [
  "function publish(bytes32 x, bytes32 y, uint8 v, bytes32 r, bytes32 s)",
  "function walletOf(bytes publicKey) view returns (address)",
  "function noteKeyOf(address wallet) view returns (bytes)",
] as const;

/** Builds the registry contract. Tests pass a fake. */
export type RegistryFactory = (address: string, abi: readonly string[], runner: Signer | Provider) => unknown;
const defaultFactory: RegistryFactory = (address, abi, runner) => new Contract(address, abi, runner);

interface RegistryReads {
  walletOf(publicKey: string): Promise<string>;
  noteKeyOf(wallet: string): Promise<string>;
}

interface PublishTx {
  hash: string;
  wait(): Promise<unknown>;
}

interface RegistryWrites {
  publish(x: string, y: string, v: number, r: string, s: string, ...overrides: [{ gasLimit: bigint }] | []): Promise<PublishTx>;
}

/** The wallet that published this compressed note key, or null when no wallet has. */
export async function lookupWallet({
  provider,
  registry,
  publicKey,
  contractFactory = defaultFactory,
}: {
  provider: Provider;
  registry: string;
  publicKey: string;
  contractFactory?: RegistryFactory;
}): Promise<string | null> {
  const wallet = await (contractFactory(registry, REGISTRY_ABI, provider) as RegistryReads).walletOf(publicKey);
  return wallet === ZeroAddress ? null : getAddress(wallet);
}

/** The compressed note key a wallet published, or null when it has published none. */
export async function lookupNoteKey({
  provider,
  registry,
  wallet,
  contractFactory = defaultFactory,
}: {
  provider: Provider;
  registry: string;
  wallet: string;
  contractFactory?: RegistryFactory;
}): Promise<string | null> {
  const key = await (contractFactory(registry, REGISTRY_ABI, provider) as RegistryReads).noteKeyOf(wallet);
  return key === "0x" ? null : key.toLowerCase();
}

/** A compressed note key: 0x02 or 0x03, then 32 bytes in hex. Hex letters may be upper or lower case. */
const NOTE_KEY_FORM = /^0x0[23][0-9a-fA-F]{64}$/;
const KEY_REFUSED = "Paste the 33-byte note key, starting 0x02 or 0x03.";

/** The note key in pasted text, trimmed and in lowercase. Any other form is refused, so no chain call is made with it. */
export function parseNoteKey(text: string): string {
  const key = text.trim();
  if (!NOTE_KEY_FORM.test(key)) throw new Error(KEY_REFUSED);
  return key.toLowerCase();
}

/** The compressed note key a wallet published, read through the read endpoints with retry. Null when none. */
export async function noteKeyFor({
  config,
  wallet,
  contractFactory = defaultFactory,
  read,
}: {
  config: ChainConfig;
  wallet: string;
  contractFactory?: RegistryFactory;
  read?: ReadRetryOptions;
}): Promise<string | null> {
  const registry = config.noteKeyRegistry;
  if (!registry) throw new Error("This network has no note key registry yet.");
  return withReadRetry(readNetworkFor(config.chainId), (provider) => lookupNoteKey({ provider, registry, wallet, contractFactory }), read);
}

/**
 * The wallet the chain published for this compressed note key, or null when no wallet has published it. The read goes
 * through the read endpoints with retry, so a failed read throws instead of looking like an unpublished key.
 */
export async function walletForKey({
  config,
  publicKey,
  contractFactory = defaultFactory,
  read,
}: {
  config: ChainConfig;
  publicKey: string;
  contractFactory?: RegistryFactory;
  read?: ReadRetryOptions;
}): Promise<string | null> {
  const key = parseNoteKey(publicKey);
  const registry = config.noteKeyRegistry;
  if (!registry) throw new Error("This network has no note key registry yet.");
  return withReadRetry(readNetworkFor(config.chainId), (provider) => lookupWallet({ provider, registry, publicKey: key, contractFactory }), read);
}

/** What the registry shows for a wallet, compared with the note key that wallet derives now. */
export type PublishedKeyCheck = { state: "none" } | { state: "match" } | { state: "different"; publishedKey: string };

/** Compares the key the registry shows (lowercase, or null for none) with the wallet's derived compressed key. */
export function comparePublishedKey(published: string | null, derivedPublicKey: string): PublishedKeyCheck {
  if (published === null) return { state: "none" };
  if (published === derivedPublicKey.toLowerCase()) return { state: "match" };
  return { state: "different", publishedKey: published };
}

/**
 * Compares the key the registry shows for a wallet with the key the wallet derives now. A failed read rejects, so the
 * caller can hold claims instead of reading the failure as no key.
 */
export async function checkPublishedKey({
  provider,
  registry,
  wallet,
  derivedPublicKey,
  contractFactory = defaultFactory,
}: {
  provider: Provider;
  registry: string;
  wallet: string;
  derivedPublicKey: string;
  contractFactory?: RegistryFactory;
}): Promise<PublishedKeyCheck> {
  return comparePublishedKey(await lookupNoteKey({ provider, registry, wallet, contractFactory }), derivedPublicKey);
}

/** The read network for a chain id. The registry is on QIE Testnet and QIE Mainnet only. */
function readNetworkFor(chainId: number): ReadNetwork {
  if (chainId === 1990) return "mainnet";
  if (chainId === 1983) return "testnet";
  throw new Error("The note key registry is only on QIE Testnet and QIE Mainnet.");
}

/**
 * Publishes the note key for `wallet`. The note key signs the registry digest, so only the holder of the key can publish it.
 * The publish is read back through the read endpoints, and a publish the registry does not show is an error.
 */
export async function publishNoteKey({
  signer,
  config,
  noteKey,
  wallet,
  contractFactory = defaultFactory,
  read,
}: {
  signer: Signer;
  config: ChainConfig;
  noteKey: NoteKey;
  wallet: string;
  contractFactory?: RegistryFactory;
  read?: ReadRetryOptions;
}): Promise<{ txHash: string }> {
  const registry = config.noteKeyRegistry;
  if (!registry) throw new Error("This network has no note key registry yet.");
  const owner = await signer.getAddress();
  if (getAddress(owner) !== getAddress(wallet)) throw new Error("The connected wallet changed. Reconnect and try again.");
  await preflight(signer, config, [{ address: registry, label: "note key registry" }]);
  const { x, y, v, r, s } = signRegistryPublish(noteKey.privateKey, config.chainId, registry, wallet);
  const args = [x, y, v, r, s] as const;
  const tx = await sendWithGasFallback(
    (o) => (contractFactory(registry, REGISTRY_ABI, signer) as RegistryWrites).publish(...args, ...gasArgs(o)),
    FALLBACK_GAS.publishNoteKey,
    officialFit(config.chainId, owner, registry, REGISTRY_ABI, "publish", args)
  );
  await tx.wait();
  const shown = await withReadRetry(
    readNetworkFor(config.chainId),
    (provider) => lookupNoteKey({ provider, registry, wallet, contractFactory }),
    read
  );
  if (shown !== noteKey.publicKey.toLowerCase()) throw new Error("The publish did not show up on chain. Try again.");
  return { txHash: tx.hash };
}
