#!/usr/bin/env node
import { createInterface } from "node:readline";
import { Wallet } from "ethers";
import { ChartaClient } from "charta-sdk";
import { ChartaMcpServer, type JsonRpcRequest } from "./server.js";

// Both are optional. With no URL the SDK finds the hosted API, and with no key a wallet signature is enough.
const baseUrl = process.env.CHARTA_API_URL || undefined;
const apiKey = process.env.CHARTA_API_KEY || undefined;
const privateKey = process.env.CHARTA_SIGNER_PRIVATE_KEY;

if (!privateKey) {
  console.error("CHARTA_SIGNER_PRIVATE_KEY env var is required");
  process.exit(1);
}

const signer = new Wallet(privateKey);
const network = process.env.CHARTA_NETWORK === "mainnet" ? "mainnet" : undefined;
const client = new ChartaClient({ baseUrl, apiKey, signer, network });
const server = new ChartaMcpServer(client);

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const req = JSON.parse(trimmed) as JsonRpcRequest;
    const res = await server.handleRequest(req);
    if (res) {
      process.stdout.write(JSON.stringify(res) + "\n");
    }
  } catch (err) {
    process.stdout.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: `Parse error: ${(err as Error).message}` },
      }) + "\n"
    );
  }
});
