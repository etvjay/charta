import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { Wallet, verifyMessage, AbiCoder, getAddress, keccak256, toUtf8Bytes } from "ethers";
import {
  QieDealClient,
  computeDealId,
  randomDealSalt,
  encodePlonkProof,
  joinSplitApprovalDigest,
  claimApprovalDigest,
  type PlonkProof,
  type PlonkG1,
} from "../src/index.js";

const SNARK_FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const FIXTURE_CREATOR = getAddress("0x1111111111111111111111111111111111111111");
const FIXTURE_SALT = keccak256(toUtf8Bytes("PLONK-FIXTURE-SALT"));
// Same value as DEAL_ID in contracts/test/fixtures/PlonkFixtures.sol.
const FIXTURE_DEAL_ID = "0x1601e2668a819f78cb5d39a701434e7c593deacb899dde380a3609636d5c8fb7";

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function captureFetch(payload: unknown = { ok: true }) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return jsonResponse(payload);
  }) as unknown as typeof fetch;
  return { calls, fetchFn };
}

describe("computeDealId (SPEC A)", () => {
  it("matches the PLONK fixture vector for creator 0x1111... and keccak256('PLONK-FIXTURE-SALT')", () => {
    expect(computeDealId(FIXTURE_CREATOR, FIXTURE_SALT)).toBe(FIXTURE_DEAL_ID);
  });

  it("returns a 32-byte value below the BN254 scalar field", () => {
    const id = BigInt(computeDealId(FIXTURE_CREATOR, FIXTURE_SALT));
    expect(id < SNARK_FIELD).toBe(true);
    expect(id < 1n << 253n).toBe(true);
  });

  it("depends on the creator address", () => {
    const other = getAddress("0x2222222222222222222222222222222222222222");
    expect(computeDealId(other, FIXTURE_SALT)).not.toBe(FIXTURE_DEAL_ID);
  });
});

describe("randomDealSalt", () => {
  it("returns a fresh 0x-prefixed 32-byte hex string", () => {
    const a = randomDealSalt();
    const b = randomDealSalt();
    expect(a).toMatch(/^0x[0-9a-f]{64}$/);
    expect(b).toMatch(/^0x[0-9a-f]{64}$/);
    expect(a).not.toBe(b);
  });
});

describe("encodePlonkProof", () => {
  // Field names follow snarkjs plonk.fullProve output. The order of the 24 words follows
  // snarkjs exportSolidityCallData: A, B, C, Z, T1, T2, T3, Wxi, Wxiw (x then y), then six evaluations.
  function namedProof(): PlonkProof {
    const pt = (i: number): PlonkG1 => [String(i), String(i + 100), "1"];
    return {
      protocol: "plonk",
      curve: "bn128",
      A: pt(0), B: pt(2), C: pt(4), Z: pt(6), T1: pt(8), T2: pt(10), T3: pt(12),
      Wxi: pt(14), Wxiw: pt(16),
      eval_a: "18", eval_b: "19", eval_c: "20", eval_s1: "21", eval_s2: "22", eval_zw: "23",
    };
  }

  it("encodes the proof as abi.encode(uint256[24]), 768 bytes", () => {
    const { proof } = encodePlonkProof(namedProof(), ["7", "8"]);
    expect(proof).toMatch(/^0x[0-9a-f]+$/);
    expect((proof.length - 2) / 2).toBe(768);
  });

  it("orders the 24 words as snarkjs exportSolidityCallData does", () => {
    const { proof } = encodePlonkProof(namedProof(), ["7", "8"]);
    // Point i contributes x = 2i and y = 2i + 100. Evaluations are 18..23.
    const words: bigint[] = [];
    for (let i = 0; i < 9; i++) {
      words.push(BigInt(i * 2));
      words.push(BigInt(i * 2 + 100));
    }
    for (let v = 18n; v <= 23n; v++) words.push(v);
    const expected = AbiCoder.defaultAbiCoder().encode(["uint256[24]"], [words]);
    expect(proof).toBe(expected);
  });

  it("returns public signals as bytes32 hex words", () => {
    const { publicInputs } = encodePlonkProof(namedProof(), ["7", "8"]);
    expect(publicInputs).toEqual([
      "0x" + "00".repeat(31) + "07",
      "0x" + "00".repeat(31) + "08",
    ]);
  });
});

describe("request signing (SPEC B)", () => {
  it("signs the readable request message over the exact body bytes", async () => {
    const wallet = Wallet.createRandom();
    const { calls, fetchFn } = captureFetch({ dealId: "X" });
    const client = new QieDealClient({ baseUrl: "http://api.test/", apiKey: "k_test", signer: wallet, fetchFn });

    await client.createDeal({ dealId: "SIGN-1", expiresAt: 1_900_000_000, legs: [] });

    const { url, init } = calls[0];
    expect(url).toBe("http://api.test/api/deals");
    const sentBody = init.body as string;
    const headers = init.headers as Record<string, string>;
    const bodyHash = createHash("sha256").update(Buffer.from(sentBody, "utf8")).digest("hex");
    const message = ["Charta API request","This signs in to the Charta API. It is not a transaction, costs nothing and moves no funds.","",`Wallet: ${wallet.address.toLowerCase()}`,`Request: POST ${"/api/deals"}`,`Time: ${headers["x-auth-timestamp"]}`,`Nonce: ${headers["x-auth-nonce"]}`,`Body SHA-256: ${bodyHash}`].join("\n");
    expect(verifyMessage(message, headers["x-wallet-signature"])).toBe(wallet.address);
    expect(headers["x-wallet-address"]).toBe(wallet.address);
    expect(headers["x-api-key"]).toBe("k_test");
  });

  it("sends the same bytes that were hashed (no re-serialization)", async () => {
    const wallet = Wallet.createRandom();
    const { calls, fetchFn } = captureFetch({ dealId: "X" });
    const client = new QieDealClient({ baseUrl: "http://api.test", apiKey: "k", signer: wallet, fetchFn });
    const input = { dealId: "BYTES-1", expiresAt: 1_900_000_000, legs: [], note: "caf\u00e9" };
    await client.createDeal(input);

    const sent = calls[0].init.body as string;
    expect(sent).toBe(JSON.stringify(input));
    const headers = calls[0].init.headers as Record<string, string>;
    const hash = createHash("sha256").update(sent, "utf8").digest("hex");
    const message = ["Charta API request","This signs in to the Charta API. It is not a transaction, costs nothing and moves no funds.","",`Wallet: ${wallet.address.toLowerCase()}`,`Request: POST ${"/api/deals"}`,`Time: ${headers["x-auth-timestamp"]}`,`Nonce: ${headers["x-auth-nonce"]}`,`Body SHA-256: ${hash}`].join("\n");
    expect(verifyMessage(message, headers["x-wallet-signature"])).toBe(wallet.address);
  });

  it("uses the empty-string SHA-256 for requests without a body and uppercases the method", async () => {
    const wallet = Wallet.createRandom();
    const { calls, fetchFn } = captureFetch({ deals: [], total: 0, limit: 2, offset: 0 });
    const client = new QieDealClient({ baseUrl: "http://api.test", apiKey: "k", signer: wallet, fetchFn });

    await client.listDeals({ limit: 2 });

    const { url, init } = calls[0];
    expect(url).toBe("http://api.test/api/deals?limit=2");
    expect(init.body).toBeUndefined();
    const headers = init.headers as Record<string, string>;
    const emptyHash = createHash("sha256").update("").digest("hex");
    expect(emptyHash).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    const message = ["Charta API request","This signs in to the Charta API. It is not a transaction, costs nothing and moves no funds.","",`Wallet: ${wallet.address.toLowerCase()}`,`Request: GET ${"/api/deals?limit=2"}`,`Time: ${headers["x-auth-timestamp"]}`,`Nonce: ${headers["x-auth-nonce"]}`,`Body SHA-256: ${emptyHash}`].join("\n");
    expect(verifyMessage(message, headers["x-wallet-signature"])).toBe(wallet.address);
  });
});

describe("createDeal dealSalt passthrough", () => {
  it("sends dealSalt in the body and returns dealSalt and dealIdBytes32 from the response", async () => {
    const wallet = Wallet.createRandom();
    const salt = randomDealSalt();
    const dealIdBytes32 = computeDealId(wallet.address, salt);
    const { calls, fetchFn } = captureFetch({ dealId: "SALT-1", dealIdBytes32, dealSalt: salt });
    const client = new QieDealClient({ baseUrl: "http://api.test", apiKey: "k", signer: wallet, fetchFn });

    const res = await client.createDeal({ dealId: "SALT-1", dealSalt: salt, expiresAt: 1_900_000_000, legs: [] });

    expect(JSON.parse(calls[0].init.body as string).dealSalt).toBe(salt);
    expect(res.dealSalt).toBe(salt);
    expect(res.dealIdBytes32).toBe(dealIdBytes32);
  });
});

// Transfer-approval digest vectors. The expected values were computed with the Foundry CLI (cast 1.7.1),
// not with the TypeScript helpers, from the formulas in contracts/src/interfaces/IConfidentialDealVault.sol:
//   DEAL          = cast keccak "qie-sdk-vector-deal"
//   IN_C          = cast keccak "js-in-commitment"
//   IN_N          = cast keccak "js-in-nullifier"
//   OUT0          = cast keccak "js-out-commitment-0"
//   OUT1          = cast keccak "js-out-commitment-1"
//   N0            = cast from-utf8 "note-ciphertext-zero"
//   N1            = cast from-utf8 "note-ciphertext-one"
//   JS_TH         = cast keccak "QIE-JOINSPLIT-APPROVAL-V1"
//   PAIR          = cast abi-encode "f(bytes,bytes)" "$N0" "$N1"
//   PAIR_HASH     = cast keccak "$PAIR"
//   NOTES_HASH    = python3: hex(int(PAIR_HASH, 16) >> 3), zero-padded to 32 bytes
//   JS_ENC        = cast abi-encode "f(bytes32,bytes32,uint8,bytes32,bytes32,bytes32,bytes32,bytes32)" "$JS_TH" "$DEAL" 1 "$IN_C" "$IN_N" "$OUT0" "$OUT1" "$NOTES_HASH"
//   JS_DIGEST     = cast keccak "$JS_ENC"
//   CL_TH         = cast keccak "QIE-CLAIM-APPROVAL-V1"
//   CL_C          = cast keccak "claim-commitment-vector"
//   CL_N          = cast keccak "claim-nullifier-vector"
//   STEALTH       = 0x1111111111111111111111111111111111111111
//   CL_ENC        = cast abi-encode "f(bytes32,bytes32,uint8,bytes32,bytes32,address,uint256)" "$CL_TH" "$DEAL" 1 "$CL_C" "$CL_N" "$STEALTH" 1000000000
//   CL_DIGEST     = cast keccak "$CL_ENC"
const VEC_DEAL = "0xdddbe657982b6dc3019570e37bc235eeb79429710e8098fe29ba63570d4b3f0c";
const VEC_IN_C = "0xe0a83be0011ad63aefb6b6126eba25306166533cc77cffb9da28a463614af979";
const VEC_IN_N = "0x9eb144504151571f71e4ea7d698971cb7ea7496494a3687954b700dd488e1651";
const VEC_OUT0 = "0xfb48b34dff1633814c4a151ff585c0ab341405030708f2f7485f9e195fc9d767";
const VEC_OUT1 = "0x6ab3126d57809f53c57b280075e2825dd6bc7de4041fd0313fee26663b59a881";
const VEC_N0 = "0x6e6f74652d636970686572746578742d7a65726f";
const VEC_N1 = "0x6e6f74652d636970686572746578742d6f6e65";
const VEC_JS_DIGEST = "0x31f08eddb162a0f4f5d01164f1ccf78afa90e547367719db96fb9be2c2e7923b";
const VEC_CL_C = "0xce1c8f05b49e4f419229e5fb44d615726672a2a7ca5d4911f5712f09edd958d1";
const VEC_CL_N = "0x72664521398573fa66794b7ac195c353ec53666b9781b6860ce6d0ec8bd34df3";
const VEC_STEALTH = "0x1111111111111111111111111111111111111111";
const VEC_CL_DIGEST = "0x30fde60433ed7490e4cfad94f9b019c2b97954ab285dcb7838dbdba9bafc65c7";

describe("transfer approval digests (cast vectors)", () => {
  it("joinSplitApprovalDigest matches the cast-computed JoinSplit digest", () => {
    const digest = joinSplitApprovalDigest({
      dealId: VEC_DEAL,
      legIndex: 1,
      inCommitment: VEC_IN_C,
      inNullifier: VEC_IN_N,
      outCommitments: [VEC_OUT0, VEC_OUT1],
      encryptedNotes: [VEC_N0, VEC_N1],
    });
    expect(digest).toBe(VEC_JS_DIGEST);
  });

  it("claimApprovalDigest matches the cast-computed claim digest", () => {
    const digest = claimApprovalDigest({
      dealId: VEC_DEAL,
      legIndex: 1,
      commitment: VEC_CL_C,
      nullifier: VEC_CL_N,
      stealthAddress: VEC_STEALTH,
      amount: 1000000000n,
    });
    expect(digest).toBe(VEC_CL_DIGEST);
  });

  it("changes when the leg index changes", () => {
    const base = { dealId: VEC_DEAL, legIndex: 1, commitment: VEC_CL_C, nullifier: VEC_CL_N, stealthAddress: VEC_STEALTH, amount: 1000000000n };
    expect(claimApprovalDigest({ ...base, legIndex: 2 })).not.toBe(VEC_CL_DIGEST);
  });
});
