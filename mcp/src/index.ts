#!/usr/bin/env node
import { createInterface } from "node:readline";
import { Wallet } from "ethers";
import { ChartaClient } from "charta-sdk";
import { ChartaMcpServer, type JsonRpcRequest } from "./server.js";

const baseUrl = process.env.CHARTA_API_URL ?? "http://127.0.0.1:4000";
const apiKey = process.env.CHARTA_API_KEY ?? "";
const privateKey = process.env.CHARTA_SIGNER_PRIVATE_KEY;

if (!apiKey || !privateKey) {
  console.error("CHARTA_API_KEY and CHARTA_SIGNER_PRIVATE_KEY env vars are required");
  process.exit(1);
}

const signer = new Wallet(privateKey);
const client = new ChartaClient({ baseUrl, apiKey, signer });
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
