import { Wallet } from "../../api/node_modules/ethers/lib.esm/index.js";
import { existsSync, writeFileSync } from "node:fs";

// Creates the fresh mainnet QA key. The private key is written to a 0600 file and never printed.
const path = process.env.QA_KEY_FILE;
if (!path) throw new Error("set QA_KEY_FILE to a path outside the repo (see scripts/qa/README.md)");
if (existsSync(path)) throw new Error("key file already exists; refusing to overwrite");
const w = Wallet.createRandom();
writeFileSync(path, w.privateKey + "\n", { mode: 0o600 });
console.log("created", path, "address", w.address);
