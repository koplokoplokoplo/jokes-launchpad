#!/usr/bin/env node
// Wait for a consensus decision on a tx hash and print the outcome.
// Usage: node scripts/wait.mjs <tx-hash>
import { createClient } from "/home/hatch/workspace/ethpq/keccak/keccak-proving-pnp-tools/node_modules/genlayer-js/dist/index.js";
import { studionet } from "/home/hatch/workspace/ethpq/keccak/keccak-proving-pnp-tools/node_modules/genlayer-js/dist/chains/index.js";

const hash = process.argv[2];
const client = createClient({ chain: studionet });
const tx = await client.waitForDecision({ hash, interval: 5000, retries: 180 });
console.log(
  JSON.stringify(
    {
      hash,
      status: tx?.statusName ?? tx?.status,
      result: tx?.resultName ?? tx?.result,
      execution: tx?.txExecutionResultName ?? tx?.txExecutionResult,
      to: tx?.to_address,
    },
    null,
    2
  )
);
