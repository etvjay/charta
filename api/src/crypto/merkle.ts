import { AbiCoder, keccak256 } from "ethers";

const abiCoder = AbiCoder.defaultAbiCoder();

function hashPair(a: string, b: string): string {
  return a.toLowerCase() <= b.toLowerCase()
    ? keccak256(abiCoder.encode(["bytes32", "bytes32"], [a, b]))
    : keccak256(abiCoder.encode(["bytes32", "bytes32"], [b, a]));
}

/**
 * Leaf of one deal leg. Legacy legs commit to (dealId, legIndex, commitment, amount). Sealed legs
 * also commit to the hash of their ciphertext, so the root pins the sealed terms.
 */
export function computeLegLeaf(
  dealIdBytes32: string,
  legIndex: number,
  commitment: string,
  amount: bigint,
  sealedTermsHash?: string
): string {
  if (sealedTermsHash === undefined) {
    return keccak256(
      abiCoder.encode(
        ["bytes32", "uint8", "bytes32", "uint256"],
        [dealIdBytes32, legIndex, commitment, amount]
      )
    );
  }
  return keccak256(
    abiCoder.encode(
      ["bytes32", "uint8", "bytes32", "uint256", "bytes32"],
      [dealIdBytes32, legIndex, commitment, amount, sealedTermsHash]
    )
  );
}

export function buildDealMerkleTree(leaves: string[]): {
  root: string;
  proofs: string[][];
} {
  if (leaves.length === 0) {
    throw new Error("Cannot build Merkle tree with zero leaves");
  }

  let level = [...leaves];
  const layers: string[][] = [level];

  while (level.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = i + 1 < level.length ? level[i + 1] : left;
      next.push(hashPair(left, right));
    }
    level = next;
    layers.push(level);
  }

  const proofs: string[][] = leaves.map((_, idx) => {
    const proof: string[] = [];
    let currentIdx = idx;
    for (let layerIdx = 0; layerIdx < layers.length - 1; layerIdx++) {
      const currentLayer = layers[layerIdx];
      const siblingIdx = currentIdx % 2 === 0 ? currentIdx + 1 : currentIdx - 1;
      const sibling =
        siblingIdx < currentLayer.length ? currentLayer[siblingIdx] : currentLayer[currentIdx];
      proof.push(sibling);
      currentIdx = Math.floor(currentIdx / 2);
    }
    return proof;
  });

  return { root: layers[layers.length - 1][0], proofs };
}

export function verifyMerkleProof(leaf: string, proof: string[], root: string): boolean {
  let computed = leaf;
  for (const sibling of proof) {
    computed = hashPair(computed, sibling);
  }
  return computed.toLowerCase() === root.toLowerCase();
}
