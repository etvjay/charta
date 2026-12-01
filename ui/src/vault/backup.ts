import { getBytes, hexlify, scrypt, toUtf8Bytes } from "ethers";
import type { Note } from "../transfers/notes";
import type { NoteKeyring } from "../transfers/noteKey";

export interface BackupData {
  address: string;
  ring: NoteKeyring;
  notes: Record<string, Note[]>;
}

interface BackupFile {
  charta: "vault-backup";
  v: 1;
  kdf: { name: "scrypt"; N: number; r: number; p: number; salt: string };
  iv: string;
  ct: string;
}

const enc = new TextEncoder();
const dec = new TextDecoder();
const N = 2 ** 15;
const R = 8;
const P = 1;
export const MIN_PASSWORD = 8;

async function aesKey(password: string, salt: Uint8Array, n: number, r: number, p: number, usage: KeyUsage): Promise<CryptoKey> {
  const raw = getBytes(await scrypt(toUtf8Bytes(password.normalize("NFKC")), salt, n, r, p, 32));
  return crypto.subtle.importKey("raw", raw as BufferSource, "AES-GCM", false, [usage]);
}

/** Seals the keyring and notes under a password. The file is safe to store anywhere, and useless without the password. */
export async function exportBackup(data: BackupData, password: string): Promise<string> {
  if (password.length < MIN_PASSWORD) throw new Error("Use a password of at least " + MIN_PASSWORD + " characters.");
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await aesKey(password, salt, N, R, P, "encrypt");
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode("charta-vault-backup-v1") }, key, enc.encode(JSON.stringify(data))));
  const file: BackupFile = { charta: "vault-backup", v: 1, kdf: { name: "scrypt", N, r: R, p: P, salt: hexlify(salt) }, iv: hexlify(iv), ct: hexlify(ct) };
  return JSON.stringify(file);
}

export async function importBackup(text: string, password: string): Promise<BackupData> {
  let file: BackupFile;
  try {
    file = JSON.parse(text) as BackupFile;
  } catch {
    throw new Error("This is not a Charta backup file.");
  }
  if (file?.charta !== "vault-backup" || file.v !== 1 || file.kdf?.name !== "scrypt") throw new Error("This is not a Charta backup file.");
  const { N: n, r, p, salt } = file.kdf;
  if (![n, r, p].every((x) => Number.isInteger(x) && x > 0) || n > 2 ** 20 || r > 16 || p > 4) throw new Error("This backup uses settings that are not supported.");
  try {
    const key = await aesKey(password, getBytes(salt), n, r, p, "decrypt");
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: getBytes(file.iv) as BufferSource, additionalData: enc.encode("charta-vault-backup-v1") }, key, getBytes(file.ct) as BufferSource);
    const data = JSON.parse(dec.decode(plain)) as BackupData;
    if (typeof data.address !== "string" || !data.ring?.current || !data.notes) throw new Error("bad shape");
    return data;
  } catch {
    throw new Error("Wrong password, or the file is damaged.");
  }
}
