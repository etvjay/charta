// @vitest-environment node
import { describe, expect, it } from "vitest";
import { memoryKV } from "./kv";
import { createKeystore } from "./keystore";
import { exportBackup, importBackup } from "./backup";
import type { Note } from "../transfers/notes";

const A = "0x00000000000000000000000000000000000A11cE";
const B = "0x00000000000000000000000000000000000B0b00";
const key = (n: string) => ({ privateKey: "0x" + n.repeat(32), publicKey: "0x02" + n.repeat(32) });
const ring = { current: key("11"), legacy: [key("22")] };
const note = (salt: string): Note => ({ dealId: "0x" + "12".repeat(32), legIndex: 0, stealthAddress: A, amountBaseUnits: "5", salt, secret: "9" });

describe("keystore", () => {
  it("round-trips the ring and the notes", async () => {
    const ks = createKeystore(memoryKV());
    await ks.saveRing(A, ring);
    await ks.saveNotes(A, 1983, [note("1")]);
    expect(await ks.loadRing(A)).toEqual(ring);
    expect(await ks.loadNotes(A, 1983)).toEqual([note("1")]);
  });

  it("returns nothing for another wallet or another chain", async () => {
    const ks = createKeystore(memoryKV());
    await ks.saveRing(A, ring);
    await ks.saveNotes(A, 1983, [note("1")]);
    expect(await ks.loadRing(B)).toBeNull();
    expect(await ks.loadNotes(A, 1990)).toBeNull();
    expect(await ks.loadNotes(B, 1983)).toBeNull();
  });

  it("keeps no plaintext in the store", async () => {
    const kv = memoryKV();
    const ks = createKeystore(kv);
    await ks.saveRing(A, ring);
    await ks.saveNotes(A, 1983, [note("777")]);
    for (const k of await kv.keys()) {
      const dumped = JSON.stringify(await kv.get(k), (_, v) => (v instanceof Uint8Array ? Array.from(v) : v instanceof CryptoKey ? "CryptoKey" : v));
      expect(dumped).not.toContain("1111111111");
      expect(dumped).not.toContain("777");
    }
  });

  it("will not open a record moved to another slot", async () => {
    const kv = memoryKV();
    const ks = createKeystore(kv);
    await ks.saveRing(A, ring);
    const slot = (await kv.keys()).find((k) => k.startsWith("rec:ring|"))!;
    await kv.set(slot.replace(A.toLowerCase(), B.toLowerCase()), await kv.get(slot));
    expect(await ks.loadRing(B)).toBeNull();
  });

  it("fails closed on a tampered record", async () => {
    const kv = memoryKV();
    const ks = createKeystore(kv);
    await ks.saveNotes(A, 1983, [note("1")]);
    const slot = (await kv.keys()).find((k) => k.startsWith("rec:notes|"))!;
    const rec = (await kv.get(slot)) as { ct: Uint8Array };
    rec.ct[0] ^= 1;
    expect(await ks.loadNotes(A, 1983)).toBeNull();
  });

  it("wipes one wallet and leaves another", async () => {
    const ks = createKeystore(memoryKV());
    await ks.saveRing(A, ring);
    await ks.saveNotes(A, 1983, [note("1")]);
    await ks.saveRing(B, ring);
    await ks.wipe(A);
    expect(await ks.loadRing(A)).toBeNull();
    expect(await ks.loadNotes(A, 1983)).toBeNull();
    expect(await ks.loadRing(B)).toEqual(ring);
  });

  it("cannot read old records after the wrap key is wiped", async () => {
    const kv = memoryKV();
    const ks = createKeystore(kv);
    await ks.saveRing(A, ring);
    await ks.wipeAll();
    expect(await kv.keys()).toEqual([]);
    expect(await ks.loadRing(A)).toBeNull();
  });
});

describe("backup", () => {
  const data = { address: A, ring, notes: { "1983": [note("1")] } };

  it("round-trips with the right password", async () => {
    const file = await exportBackup(data, "correct horse battery");
    expect(await importBackup(file, "correct horse battery")).toEqual(data);
  });

  it("holds no plaintext key material", async () => {
    const file = await exportBackup(data, "correct horse battery");
    expect(file).not.toContain("1111111111");
    expect(file).not.toContain(A.slice(2, 12));
  });

  it("refuses a wrong password, a short password and a non-backup file", async () => {
    const file = await exportBackup(data, "correct horse battery");
    await expect(importBackup(file, "wrong password here")).rejects.toThrow("Wrong password");
    await expect(exportBackup(data, "short")).rejects.toThrow("at least 8");
    await expect(importBackup("{}", "correct horse battery")).rejects.toThrow("not a Charta backup");
    await expect(importBackup("nope", "correct horse battery")).rejects.toThrow("not a Charta backup");
  });

  it("refuses a file with a tampered ciphertext", async () => {
    const file = JSON.parse(await exportBackup(data, "correct horse battery"));
    file.ct = file.ct.slice(0, -2) + (file.ct.endsWith("00") ? "01" : "00");
    await expect(importBackup(JSON.stringify(file), "correct horse battery")).rejects.toThrow("Wrong password");
  });

  it("refuses absurd KDF settings instead of hanging", async () => {
    const file = JSON.parse(await exportBackup(data, "correct horse battery"));
    file.kdf.N = 2 ** 30;
    await expect(importBackup(JSON.stringify(file), "correct horse battery")).rejects.toThrow("not supported");
  });
});
