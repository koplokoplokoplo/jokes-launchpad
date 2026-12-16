#!/usr/bin/env node
// Deploy JokesLaunchpad to Studionet (61999) via genlayer-js deployContract,
// signing with the aa burner wallet through sign_legacy_tx.py (the key never
// leaves the aa vault). Usage:
//   node scripts/deploy.mjs [path-to-contract.py]
// Prints the EVM tx hash and the deployed contract address.
// Validates the contract first with getContractSchemaForCode.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createClient } from "/home/hatch/workspace/ethpq/keccak/keccak-proving-pnp-tools/node_modules/genlayer-js/dist/index.js";
import { studionet } from "/home/hatch/workspace/ethpq/keccak/keccak-proving-pnp-tools/node_modules/genlayer-js/dist/chains/index.js";
import { toAccount } from "/home/hatch/workspace/ethpq/keccak/keccak-proving-pnp-tools/node_modules/viem/_esm/accounts/index.js";

const BURNER = "0x9480bb0Dc7aAe5b13B239132105083481eE94f8C";
const SIGN_HELPER = "/home/hatch/workspace/airdrop-agent/.venv/bin/python";
const SIGN_SCRIPT = "/home/hatch/workspace/genlayer/sign_legacy_tx.py";

function signWithVault(tx) {
  const req = {
    nonce: tx.nonce?.toString() ?? "0",
    gasPrice: tx.gasPrice?.toString() ?? "0",
    gas: tx.gas?.toString() ?? "500000",
    to: tx.to,
    value: tx.value?.toString() ?? "0",
    data: tx.data ?? "0x",
    chainId: (tx.chainId ?? tx.chain?.id ?? 61999).toString(),
  };
  const out = execFileSync(SIGN_HELPER, [SIGN_SCRIPT], {
    input: JSON.stringify(req),
    encoding: "utf8",
    timeout: 120000,
  });
  return JSON.parse(out).raw;
}

const codePath =
  process.argv[2] ??
  "/home/hatch/workspace/jokes-launchpad/contracts/jokes_launchpad_v4.py";
const code = readFileSync(codePath, "utf8");
console.error(`contract bytes: ${code.length}`);

const account = toAccount({
  address: BURNER,
  async signTransaction(tx) {
    return signWithVault(tx);
  },
});

const client = createClient({ chain: studionet, account });

// 1. Validate the contract compiles on Studio before spending GEN.
const schema = await client.getContractSchemaForCode(code);
console.error("schema ok, methods:", Object.keys(schema?.methods ?? schema ?? {}).join(","));

// 2. Fee preset (same math as the Portal: ~0.1 GEN/tx).
const fees = await client.estimateTransactionFees({ numOfInitialValidators: 3 });
console.error("feeValue:", fees.feeValue?.toString());

// 3. Deploy (constructor takes no args).
const hash = await client.deployContract({ code, args: [], fees });
console.log("deploy_tx_hash:", hash);

// 4. Wait for the decision, then read the deployed address off the tx.
const tx = await client.waitForDecision({ hash, interval: 5000, retries: 120 });
const decoded = tx?.txDataDecoded ?? {};
const address = decoded.contractAddress ?? tx?.to_address ?? null;
console.log("contract_address:", address);
console.log("status:", tx?.statusName ?? tx?.status, "result:", tx?.resultName ?? tx?.result);
console.log(JSON.stringify({ hash, address, status: tx?.statusName ?? tx?.status }, null, 2));
