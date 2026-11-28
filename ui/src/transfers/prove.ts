import { AbiCoder, toBeHex } from "ethers";

export interface JoinSplitInput {
  dealId: string;
  legIndex: string;
  inCommitment: string;
  inNullifier: string;
  outCommitment0: string;
  outCommitment1: string;
  notesHash: string;
  inAmount: string;
  inStealthAddr: string;
  inSalt: string;
  inSecret: string;
  outAmount0: string;
  outStealthAddr0: string;
  outSalt0: string;
  outAmount1: string;
  outStealthAddr1: string;
  outSalt1: string;
}

type G1 = readonly [string, string, string?];
interface PlonkProofJson {
  A: G1; B: G1; C: G1; Z: G1; T1: G1; T2: G1; T3: G1; Wxi: G1; Wxiw: G1;
  eval_a: string; eval_b: string; eval_c: string; eval_s1: string; eval_s2: string; eval_zw: string;
}

export interface ClaimInput {
  dealId: string;
  commitment: string;
  nullifier: string;
  amount: string;
  legIndex: string;
  stealthAddress: string;
  salt: string;
  stealthSecret: string;
}

export const ZK_FILES = { wasm: "/zk/joinsplit.wasm", zkey: "/zk/joinsplit_plonk.zkey" } as const;
export const CLAIM_FILES = { wasm: "/zk/deal_claim.wasm", zkey: "/zk/deal_claim_plonk.zkey" } as const;

/** Packs a snarkjs PLONK proof as abi.encode(uint256[24]), the layout the vault's verifier adapter reads. */
export function encodePlonkProof(proof: PlonkProofJson): string {
  const g1 = (p: G1): bigint[] => [BigInt(p[0]), BigInt(p[1])];
  const words = [
    ...g1(proof.A), ...g1(proof.B), ...g1(proof.C), ...g1(proof.Z), ...g1(proof.T1), ...g1(proof.T2), ...g1(proof.T3),
    ...g1(proof.Wxi), ...g1(proof.Wxiw),
    BigInt(proof.eval_a), BigInt(proof.eval_b), BigInt(proof.eval_c), BigInt(proof.eval_s1), BigInt(proof.eval_s2), BigInt(proof.eval_zw),
  ];
  return AbiCoder.defaultAbiCoder().encode(["uint256[24]"], [words]);
}

export async function zkFilesAvailable(fetchFn: typeof fetch = (...a) => fetch(...a)): Promise<boolean> {
  try {
    const res = await fetchFn(ZK_FILES.zkey, { method: "HEAD" });
    const type = res.headers.get("content-type") ?? "";
    return res.ok && !type.includes("text/html");
  } catch {
    return false;
  }
}

async function prove(input: unknown, files: { wasm: string; zkey: string }): Promise<{ proof: string; publicInputs: string[] }> {
  const snarkjs = (await import("snarkjs")) as unknown as {
    plonk: { fullProve(i: unknown, wasm: string, zkey: string): Promise<{ proof: PlonkProofJson; publicSignals: string[] }> };
  };
  const { proof, publicSignals } = await snarkjs.plonk.fullProve(input, files.wasm, files.zkey);
  return { proof: encodePlonkProof(proof), publicInputs: publicSignals.map((s) => toBeHex(BigInt(s), 32)) };
}

/** Proves a split in the page. Takes about half a minute and needs the 83 MB proving key from /zk. */
export const proveJoinSplit = (input: JoinSplitInput) => prove(input, ZK_FILES);

/** Proves ownership of a note for a withdrawal. Needs the 38 MB claim proving key from /zk. */
export const proveClaim = (input: ClaimInput) => prove(input, CLAIM_FILES);
