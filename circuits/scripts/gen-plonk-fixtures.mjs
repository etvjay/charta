// Generates real snarkjs PLONK proofs for the JoinSplit and DealClaim circuits and writes them
// as a Foundry fixture library, contracts/test/fixtures/PlonkFixtures.sol.
// Run from circuits/ after building the circuits and PLONK keys:
//   node scripts/gen-plonk-fixtures.mjs
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const snarkjs = require('snarkjs');
const { buildPoseidon } = require('circomlibjs');
const { AbiCoder, getAddress, keccak256, toUtf8Bytes } = require('ethers');

const circuitsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const build = path.join(circuitsDir, 'build');
const outFile = path.resolve(circuitsDir, '..', 'contracts', 'test', 'fixtures', 'PlonkFixtures.sol');

const coder = AbiCoder.defaultAbiCoder();
const poseidon = await buildPoseidon();
const F = poseidon.F;
const H = (xs) => F.toObject(poseidon(xs));
const hex32 = (v) => '0x' + BigInt(v).toString(16).padStart(64, '0');

const ORIGINATOR = getAddress('0x1111111111111111111111111111111111111111');
const DEAL_SALT = keccak256(toUtf8Bytes('PLONK-FIXTURE-SALT'));
// Same formula as ConfidentialDealVault.computeDealId: low 253 bits of keccak256(creator, salt).
const dealId = BigInt(keccak256(coder.encode(['address', 'bytes32'], [ORIGINATOR, DEAL_SALT]))) >> 3n;

// Encrypted notes are opaque bytes. The vault hashes them into notesHash, which is a public input.
const enc0 = '0x' + '11'.repeat(64);
const enc1 = '0x' + '22'.repeat(96);
// Same formula as ConfidentialDealVault._notesHash: keccak256(abi.encode(enc0, enc1)) >> 3.
const notesHash = BigInt(keccak256(coder.encode(['bytes', 'bytes'], [enc0, enc1]))) >> 3n;

// JoinSplit, leg 0: 25 QUSDC in, 15 + 10 out. Amounts are 6-decimal base units.
const js = (() => {
  const legIndex = 0n;
  const inStealthAddr = 1111n, inAmount = 25000000n, inSalt = 555n, inSecret = 222222n;
  const outStealthAddr0 = 3333n, outAmount0 = 15000000n, outSalt0 = 333333n;
  const outStealthAddr1 = 4444n, outAmount1 = 10000000n, outSalt1 = 444444n;
  const inCommitment = H([dealId, legIndex, inStealthAddr, inAmount, inSalt]);
  const inNullifier = H([inCommitment, inSecret]);
  const outCommitment0 = H([dealId, legIndex, outStealthAddr0, outAmount0, outSalt0]);
  const outCommitment1 = H([dealId, legIndex, outStealthAddr1, outAmount1, outSalt1]);
  return {
    dealId, legIndex, inCommitment, inNullifier, outCommitment0, outCommitment1, notesHash,
    inAmount, inStealthAddr, inSalt, inSecret,
    outAmount0, outStealthAddr0, outSalt0, outAmount1, outStealthAddr1, outSalt1,
  };
})();

// DealClaim, leg 1: 10 QUSDC claimed to a stealth address.
const dc = (() => {
  const legIndex = 1n;
  const stealthAddress = BigInt('0x2222222222222222222222222222222222222222');
  const amount = 10000000n, salt = 777777n, stealthSecret = 888888n;
  const commitment = H([dealId, legIndex, stealthAddress, amount, salt]);
  const nullifier = H([commitment, stealthSecret]);
  return { dealId, commitment, nullifier, amount, legIndex, stealthAddress, salt, stealthSecret };
})();

const stringify = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.toString()]));

async function prove(name, input, expectedSignals) {
  const vk = JSON.parse(fs.readFileSync(path.join(build, `${name}_plonk_vk.json`), 'utf8'));
  const t0 = Date.now();
  const { proof, publicSignals } = await snarkjs.plonk.fullProve(
    stringify(input),
    path.join(build, `${name}_js`, `${name}.wasm`),
    path.join(build, `${name}_plonk.zkey`),
  );
  const proveMs = Date.now() - t0;
  const valid = await snarkjs.plonk.verify(vk, publicSignals, proof);
  const calldata = await snarkjs.plonk.exportSolidityCallData(proof, publicSignals);
  // snarkjs returns "[proof...][signals...]"; the two arrays hold no nested brackets.
  if (calldata.split('][').length !== 2) throw new Error(`${name}: unexpected calldata shape`);
  const [proofWords, signalWords] = JSON.parse(`[${calldata.replace('][', '],[')}]`);
  if (proofWords.length !== 24) throw new Error(`${name}: expected 24 proof words, got ${proofWords.length}`);
  if (signalWords.length !== expectedSignals) throw new Error(`${name}: expected ${expectedSignals} signals`);
  signalWords.forEach((w, i) => {
    if (BigInt(w) !== BigInt(publicSignals[i])) throw new Error(`${name}: signal ${i} mismatch`);
  });
  return { publicSignals, proofWords, signalWords, valid, proveMs };
}

const jsRes = await prove('joinsplit', js, 7);
const dcRes = await prove('deal_claim', dc, 6);
if (!jsRes.valid || !dcRes.valid) throw new Error('generated proof failed snarkjs verification');
if (BigInt(jsRes.publicSignals[6]) !== notesHash) throw new Error('notesHash signal does not match the JS hash');

const words = (arr, name) => arr.map((v, i) => `        ${name}[${i}] = ${hex32(v)};`).join('\n');
const sol = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @dev Generated by circuits/scripts/gen-plonk-fixtures.mjs from real snarkjs PLONK proofs. Do not edit by hand.
library PlonkFixtures {
    address internal constant ORIGINATOR = ${ORIGINATOR};
    bytes32 internal constant DEAL_SALT = ${DEAL_SALT};
    bytes32 internal constant DEAL_ID = ${hex32(dealId)};
    uint256 internal constant NOTES_HASH = ${notesHash};

    bytes32 internal constant IN_COMMITMENT = ${hex32(js.inCommitment)};
    bytes32 internal constant IN_NULLIFIER = ${hex32(js.inNullifier)};
    bytes32 internal constant OUT_COMMITMENT_0 = ${hex32(js.outCommitment0)};
    bytes32 internal constant OUT_COMMITMENT_1 = ${hex32(js.outCommitment1)};

    bytes32 internal constant DC_COMMITMENT = ${hex32(dc.commitment)};
    bytes32 internal constant DC_NULLIFIER = ${hex32(dc.nullifier)};
    address internal constant DC_STEALTH = ${getAddress('0x' + dc.stealthAddress.toString(16).padStart(40, '0'))};
    uint256 internal constant DC_AMOUNT = ${dc.amount};

    function encryptedNote0() internal pure returns (bytes memory) {
        return hex"${enc0.slice(2)}";
    }

    function encryptedNote1() internal pure returns (bytes memory) {
        return hex"${enc1.slice(2)}";
    }

    function joinSplitProof() internal pure returns (uint256[24] memory p) {
${words(jsRes.proofWords, 'p')}
    }

    function joinSplitSignals() internal pure returns (uint256[7] memory s) {
${words(jsRes.signalWords, 's')}
    }

    function dealClaimProof() internal pure returns (uint256[24] memory p) {
${words(dcRes.proofWords, 'p')}
    }

    function dealClaimSignals() internal pure returns (uint256[6] memory s) {
${words(dcRes.signalWords, 's')}
    }
}
`;
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, sol);
console.log(JSON.stringify({
  wrote: outFile,
  dealId: hex32(dealId),
  notesHash: notesHash.toString(),
  joinSplit: { valid: jsRes.valid, proveMs: jsRes.proveMs, signals: jsRes.signalWords.length },
  dealClaim: { valid: dcRes.valid, proveMs: dcRes.proveMs, signals: dcRes.signalWords.length },
}, null, 2));
process.exit(0);
