import { readFileSync } from "node:fs";
import { Contract, JsonRpcProvider, SigningKey, Wallet, formatEther, getAddress, keccak256, solidityPackedKeccak256 } from "../../api/node_modules/ethers/lib.esm/index.js";

// Publishes the QA wallet's note key to the QIE Testnet registry twice, then prints the gas each publish used.
// Testnet only. Prints addresses, transaction hashes, and gas. Never prints a key.
const need = (name) => {
  if (!process.env[name]) throw new Error(`set ${name} (see scripts/qa/README.md)`);
  return process.env[name];
};
const CHAIN_ID = 1983;
const RPC = "https://rpc4testnet.qie.digital/";
const REGISTRY = "0xCDb3519c7644Cd5B07e21391C1E73547a5ba41D6";
const REGISTRY_ABI = [
  "function publish(bytes32 x, bytes32 y, uint8 v, bytes32 r, bytes32 s)",
  "function noteKeyOf(address wallet) view returns (bytes)",
];
// Keep these two strings in step with ui/src/transfers/noteKey.ts.
const REGISTRY_DOMAIN = "Charta note key registry v1";
const noteKeyMessage = (address) =>
  `Charta note key v1\n${address.toLowerCase()}\nSigning this creates the key that reads your confidential notes. Only sign it on a Charta page you trust.`;

const provider = new JsonRpcProvider(RPC, CHAIN_ID, { staticNetwork: true });
const qa = new Wallet(readFileSync(need("QA_KEY_FILE"), "utf8").trim(), provider);
if (Number((await provider.getNetwork()).chainId) !== CHAIN_ID) throw new Error("The RPC is not QIE Testnet.");
const address = getAddress(qa.address);

// The note key is derived as the page derives it: the wallet signs the note message, and the key is the hash of the signature.
const noteKey = new SigningKey(keccak256(await qa.signMessage(noteKeyMessage(address))));
const pub = noteKey.publicKey; // 0x04 || x || y
const x = "0x" + pub.slice(4, 68);
const y = "0x" + pub.slice(68, 132);
const digest = solidityPackedKeccak256(["string", "uint256", "address", "address"], [REGISTRY_DOMAIN, CHAIN_ID, REGISTRY, address]);
const sig = noteKey.sign(digest);

const registry = new Contract(REGISTRY, REGISTRY_ABI, qa);
const before = await provider.getBalance(address);
const lines = [];
const gas = [];
for (const label of ["first publish", "republish"]) {
  const tx = await registry.publish(x, y, sig.v, sig.r, sig.s);
  const receipt = await tx.wait();
  gas.push(receipt.gasUsed);
  lines.push(`${label}: tx ${tx.hash} status ${receipt.status} gasUsed ${receipt.gasUsed} gasLimit ${tx.gasLimit} fee ${formatEther(receipt.gasUsed * receipt.gasPrice)} QIE`);
}
const shown = await registry.noteKeyOf(address);
lines.push(`read-back matches the derived key: ${shown.toLowerCase() === noteKey.compressedPublicKey.toLowerCase()}`);
lines.push(`QA wallet ${address} spent ${formatEther(before - (await provider.getBalance(address)))} QIE`);
console.log(lines.join("\n"));
console.log(`gasUsed: first ${gas[0]}, republish ${gas[1]}, larger ${gas[0] > gas[1] ? gas[0] : gas[1]}`);
