import { SigningKey, concat, getBytes, hexlify } from "ethers";

/**
 * Client-side sealing of deal leg terms. The operator stores ciphertext only; each role opens the
 * groups that were wrapped to its secp256k1 note key. WebCrypto and ethers only, so the same file
 * runs in Node 22 and browsers.
 */

const HKDF_INFO = "CHARTA-SEALED-TERMS-V1";
const IV_LEN = 12;
const TAG_LEN = 16;
const PUBKEY_LEN = 33;
const KEY_LEN = 32;

export interface SealedWrap {
  /** Lowercase address of the recipient. */
  to: string;
  /** Hex of [33-byte ephemeral pubkey | 12-byte iv | 16-byte tag | wrapped key]. */
  wrap: string;
}

export interface SealedGroup {
  id: string;
  /** Hex of AES-256-GCM ciphertext followed by the 16-byte tag. */
  ct: string;
  /** Hex of the 12-byte iv. */
  iv: string;
  wraps: SealedWrap[];
}

export interface SealedTerms {
  v: 1;
  groups: SealedGroup[];
}

export interface SealLegTermsInput {
  dealId: string;
  legIndex: number;
  originator: string;
  actor: string;
  observers: string[];
  approvers: string[];
  title: string;
  terms: Record<string, string>;
  redactedFieldsForActor: string[];
  redactedFieldsForObserver: string[];
  /** Lowercase address -> compressed secp256k1 note public key (0x02/0x03 + 32 bytes, hex). */
  noteKeys: Record<string, string>;
}

export interface OpenSealedTermsContext {
  dealId: string;
  legIndex: number;
  address: string;
  noteKeyPrivateKey: string;
}

interface GroupPayload {
  title?: string;
  terms?: Record<string, string>;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function subtle(): SubtleCrypto {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new Error("WebCrypto (globalThis.crypto.subtle) is not available");
  return s;
}

function randomBytes(n: number): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(n));
}

function bs(bytes: Uint8Array): BufferSource {
  return bytes as unknown as BufferSource;
}

function contentAad(dealId: string, legIndex: number, groupId: string): Uint8Array {
  return encoder.encode(JSON.stringify([HKDF_INFO, "content", dealId, legIndex, groupId]));
}

function wrapAad(dealId: string, legIndex: number, groupId: string, to: string): Uint8Array {
  return encoder.encode(JSON.stringify([HKDF_INFO, "wrap", dealId, legIndex, groupId, to.toLowerCase()]));
}

async function aesKey(raw: Uint8Array, usage: "encrypt" | "decrypt"): Promise<CryptoKey> {
  return subtle().importKey("raw", bs(raw), "AES-GCM", false, [usage]);
}

async function deriveWrapKey(sharedSecretHex: string, usage: "encrypt" | "decrypt"): Promise<CryptoKey> {
  const ikm = await subtle().importKey("raw", bs(getBytes(sharedSecretHex)), "HKDF", false, ["deriveKey"]);
  return subtle().deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: bs(new Uint8Array(32)), info: bs(encoder.encode(HKDF_INFO)) },
    ikm,
    { name: "AES-GCM", length: 256 },
    false,
    [usage]
  );
}

async function wrapKey(
  contentKey: Uint8Array,
  recipientPubKey: string,
  aad: Uint8Array
): Promise<string> {
  const ephemeral = new SigningKey(hexlify(randomBytes(32)));
  const key = await deriveWrapKey(ephemeral.computeSharedSecret(recipientPubKey), "encrypt");
  const iv = randomBytes(IV_LEN);
  const sealed = new Uint8Array(
    await subtle().encrypt({ name: "AES-GCM", iv: bs(iv), additionalData: bs(aad) }, key, bs(contentKey))
  );
  const ct = sealed.subarray(0, sealed.length - TAG_LEN);
  const tag = sealed.subarray(sealed.length - TAG_LEN);
  return hexlify(concat([getBytes(ephemeral.compressedPublicKey), iv, tag, ct]));
}

async function unwrapKey(wrapHex: string, privateKey: string, aad: Uint8Array): Promise<Uint8Array> {
  const bytes = getBytes(wrapHex);
  if (bytes.length !== PUBKEY_LEN + IV_LEN + TAG_LEN + KEY_LEN) {
    throw new Error("Invalid sealed key wrap length");
  }
  const ephemeralPub = hexlify(bytes.subarray(0, PUBKEY_LEN));
  const iv = bytes.subarray(PUBKEY_LEN, PUBKEY_LEN + IV_LEN);
  const tag = bytes.subarray(PUBKEY_LEN + IV_LEN, PUBKEY_LEN + IV_LEN + TAG_LEN);
  const ct = bytes.subarray(PUBKEY_LEN + IV_LEN + TAG_LEN);
  const key = await deriveWrapKey(new SigningKey(privateKey).computeSharedSecret(ephemeralPub), "decrypt");
  const plain = await subtle().decrypt(
    { name: "AES-GCM", iv: bs(iv), additionalData: bs(aad) },
    key,
    bs(getBytes(concat([ct, tag])))
  );
  return new Uint8Array(plain);
}

/**
 * Seals a leg's free-text fields. Audience rules mirror the API's scoped view: the originator sees
 * everything, the actor sees all but redactedFieldsForActor, and observers and approvers see all
 * but redactedFieldsForObserver. The title is never redactable, so it goes to every role.
 */
export async function sealLegTerms(input: SealLegTermsInput): Promise<SealedTerms> {
  const originator = input.originator.toLowerCase();
  const actor = input.actor.toLowerCase();
  const others = [...input.observers, ...input.approvers].map((a) => a.toLowerCase());
  const actorRedacted = new Set(input.redactedFieldsForActor);
  const observerRedacted = new Set(input.redactedFieldsForObserver);

  const audienceOf = (field: string | null): string[] => {
    const set = new Set<string>([originator]);
    if (field === null || !actorRedacted.has(field)) set.add(actor);
    if (field === null || !observerRedacted.has(field)) for (const a of others) set.add(a);
    // An address that is both actor and observer follows the actor rules, as in the scoped view.
    if (actor !== originator && field !== null && actorRedacted.has(field) && others.includes(actor)) {
      set.delete(actor);
    }
    return [...set].sort();
  };

  const byAudience = new Map<string, { audience: string[]; payload: GroupPayload }>();
  const place = (field: string | null, fill: (p: GroupPayload) => void) => {
    const audience = audienceOf(field);
    const key = audience.join(",");
    let entry = byAudience.get(key);
    if (!entry) {
      entry = { audience, payload: {} };
      byAudience.set(key, entry);
    }
    fill(entry.payload);
  };

  place(null, (p) => {
    p.title = input.title;
  });
  for (const [k, v] of Object.entries(input.terms)) {
    place(k, (p) => {
      (p.terms ??= {})[k] = v;
    });
  }

  const groups: SealedGroup[] = [];
  let index = 0;
  for (const { audience, payload } of byAudience.values()) {
    const id = "g" + index++;
    const pubKeys = audience.map((to) => {
      const pk = input.noteKeys[to];
      if (!pk) throw new Error("Missing note public key for " + to);
      return pk;
    });

    const contentKey = randomBytes(KEY_LEN);
    const iv = randomBytes(IV_LEN);
    const ct = new Uint8Array(
      await subtle().encrypt(
        { name: "AES-GCM", iv: bs(iv), additionalData: bs(contentAad(input.dealId, input.legIndex, id)) },
        await aesKey(contentKey, "encrypt"),
        bs(encoder.encode(JSON.stringify(payload)))
      )
    );
    const wraps: SealedWrap[] = [];
    for (let i = 0; i < audience.length; i++) {
      wraps.push({
        to: audience[i],
        wrap: await wrapKey(contentKey, pubKeys[i], wrapAad(input.dealId, input.legIndex, id, audience[i])),
      });
    }
    groups.push({ id, ct: hexlify(ct), iv: hexlify(iv), wraps });
  }
  return { v: 1, groups };
}

/**
 * Opens every group that has a wrap for ctx.address and merges the payloads. Groups without a wrap
 * for the caller are skipped. A wrap that fails authentication (wrong key, moved to another leg or
 * deal, tampered bytes) throws.
 */
export async function openSealedTerms(
  sealed: SealedTerms,
  ctx: OpenSealedTermsContext
): Promise<{ title?: string; terms: Record<string, string> }> {
  if (sealed?.v !== 1 || !Array.isArray(sealed.groups)) throw new Error("Unsupported sealed terms format");
  const me = ctx.address.toLowerCase();
  const out: { title?: string; terms: Record<string, string> } = { terms: {} };

  for (const group of sealed.groups) {
    const mine = group.wraps.find((w) => w.to.toLowerCase() === me);
    if (!mine) continue;
    const contentKey = await unwrapKey(
      mine.wrap,
      ctx.noteKeyPrivateKey,
      wrapAad(ctx.dealId, ctx.legIndex, group.id, me)
    );
    const plain = await subtle().decrypt(
      {
        name: "AES-GCM",
        iv: bs(getBytes(group.iv)),
        additionalData: bs(contentAad(ctx.dealId, ctx.legIndex, group.id)),
      },
      await aesKey(contentKey, "decrypt"),
      bs(getBytes(group.ct))
    );
    const payload = JSON.parse(decoder.decode(plain)) as GroupPayload;
    if (typeof payload.title === "string") out.title = payload.title;
    if (payload.terms) Object.assign(out.terms, payload.terms);
  }
  return out;
}
