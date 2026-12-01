import type { Note } from "../transfers/notes";
import type { NoteKey, NoteKeyring } from "../transfers/noteKey";
import type { KV } from "./kv";

const WRAP_KEY = "wrapKey";
const PREFIX = "rec:";

interface Record1 {
  v: 1;
  iv: Uint8Array;
  ct: Uint8Array;
}

/**
 * Encrypted local storage for the note keyring and the notes. Every record is sealed with AES-GCM under a
 * non-extractable key that lives only in the same browser store, and bound to its kind, wallet and chain so
 * a record cannot be moved to another slot. This keeps the data unreadable in a copied profile or a raw dump.
 * It does not defend against script running in this page, which can use the key like the app does.
 */
export interface Keystore {
  saveRing(address: string, ring: NoteKeyring): Promise<void>;
  loadRing(address: string): Promise<NoteKeyring | null>;
  saveNotes(address: string, chainId: number, notes: Note[]): Promise<void>;
  loadNotes(address: string, chainId: number): Promise<Note[] | null>;
  wipe(address: string): Promise<void>;
  wipeAll(): Promise<void>;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

export function createKeystore(kv: KV, cryptoImpl: Crypto = globalThis.crypto): Keystore {
  const subtle = cryptoImpl.subtle;

  async function wrapKey(): Promise<CryptoKey> {
    const existing = await kv.get(WRAP_KEY);
    if (existing) return existing as CryptoKey;
    const key = await subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    await kv.set(WRAP_KEY, key);
    return key;
  }

  const slot = (kind: string, address: string, chainId?: number) => `${kind}|${address.toLowerCase()}|${chainId ?? "-"}`;

  async function put(kind: string, address: string, chainId: number | undefined, value: unknown): Promise<void> {
    const iv = cryptoImpl.getRandomValues(new Uint8Array(12));
    const aad = enc.encode(slot(kind, address, chainId));
    const ct = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad }, await wrapKey(), enc.encode(JSON.stringify(value))));
    const record: Record1 = { v: 1, iv, ct };
    await kv.set(PREFIX + slot(kind, address, chainId), record);
  }

  async function get<T>(kind: string, address: string, chainId?: number): Promise<T | null> {
    const record = (await kv.get(PREFIX + slot(kind, address, chainId))) as Record1 | undefined;
    if (!record || record.v !== 1) return null;
    try {
      const aad = enc.encode(slot(kind, address, chainId));
      const plain = await subtle.decrypt({ name: "AES-GCM", iv: record.iv as BufferSource, additionalData: aad }, await wrapKey(), record.ct as BufferSource);
      return JSON.parse(dec.decode(plain)) as T;
    } catch {
      return null;
    }
  }

  return {
    saveRing: (address, ring) => put("ring", address, undefined, ring),
    loadRing: async (address) => {
      const ring = await get<NoteKeyring>("ring", address);
      return ring && isKey(ring.current) && Array.isArray(ring.legacy) && ring.legacy.every(isKey) ? ring : null;
    },
    saveNotes: (address, chainId, notes) => put("notes", address, chainId, notes),
    loadNotes: (address, chainId) => get<Note[]>("notes", address, chainId),
    wipe: async (address) => {
      const tail = "|" + address.toLowerCase() + "|";
      for (const k of await kv.keys()) if (k.startsWith(PREFIX) && k.includes(tail)) await kv.delete(k);
    },
    wipeAll: async () => {
      for (const k of await kv.keys()) if (k.startsWith(PREFIX) || k === WRAP_KEY) await kv.delete(k);
    },
  };
}

function isKey(k: unknown): k is NoteKey {
  return typeof k === "object" && k !== null && typeof (k as NoteKey).privateKey === "string" && typeof (k as NoteKey).publicKey === "string";
}
