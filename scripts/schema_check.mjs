#!/usr/bin/env node
// Schema-check only: validates a contract compiles on Studio without deploying.
// Usage: node scripts/schema_check.mjs <path-to-contract.py>
import { readFileSync } from "node:fs";
import { createClient } from "/home/hatch/workspace/ethpq/keccak/keccak-proving-pnp-tools/node_modules/genlayer-js/dist/index.js";
import { studionet } from "/home/hatch/workspace/ethpq/keccak/keccak-proving-pnp-tools/node_modules/genlayer-js/dist/chains/index.js";

const codePath = process.argv[2];
const code = readFileSync(codePath, "utf8");
console.error(`contract bytes: ${code.length}`);
const client = createClient({ chain: studionet });
const schema = await client.getContractSchemaForCode(code);
console.log("schema ok, methods:", Object.keys(schema?.methods ?? schema ?? {}).join(","));
