#!/usr/bin/env node
// Call JokesLaunchpad on Studionet (61999) via genlayer-js, signing writes
// with the aa burner wallet through sign_legacy_tx.py (key never leaves
// the aa vault). Usage:
//   node scripts/call.mjs read  <method> '<args-json>'
//   node scripts/call.mjs write <method> '<args-json>' [valueWei]
//   node scripts/call.mjs tx    <tx-hash>   (fetch tx + decision status)
// Reads print the decoded return value; writes print the tx hash.
import { execFileSync } from "node:child_process";
import { createClient } from "/home/hatch/workspace/ethpq/keccak/keccak-proving-pnp-tools/node_modules/genlayer-js/dist/index.js";
import { CalldataAddress } from "/home/hatch/workspace/ethpq/keccak/keccak-proving-pnp-tools/node_modules/genlayer-js/dist/chunk-KBLQL6W3.js";
import { studionet } from "/home/hatch/workspace/ethpq/keccak/keccak-proving-pnp-tools/node_modules/genlayer-js/dist/chains/index.js";
import { toAccount } from "/home/hatch/workspace/ethpq/keccak/keccak-proving-pnp-tools/node_modules/viem/_esm/accounts/index.js";

const CONTRACT =
  process.env.CONTRACT_ADDRESS || "0x78D8245F7Ae6449717533BA974a1b50BCcB370B8"; // live v5; override with CONTRACT_ADDRESS for older deployments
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

const [mode, method, argsJson, valueWei] = process.argv.slice(2);
const account = toAccount({
  address: BURNER,
  async signTransaction(tx) {
    return signWithVault(tx);
  },
});
const client = createClient({ chain: studionet, account });

if (mode === "tx") {
  const tx = await client.getTransaction({ hash: method });
  console.log(JSON.stringify(tx, (k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
  process.exit(0);
}

const args = argsJson ? JSON.parse(argsJson) : [];
// Address params must be CalldataAddress (20 bytes), NOT plain strings:
// a plain "0x..." string is encoded as a string and never equals a stored
// Address. Pass {"$addr": "0x..."} in the args JSON for address params.
function hexToBytes(hex) {
  const h = hex.startsWith("0x") ? hex.slice(2) : hex;
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(2 * i, 2 * i + 2), 16);
  return out;
}
function encodeArgs(a) {
  if (Array.isArray(a)) return a.map(encodeArgs);
  if (a && typeof a === "object" && typeof a.$addr === "string")
    return new CalldataAddress(hexToBytes(a.$addr));
  return a;
}
const encArgs = encodeArgs(args);
if (mode === "read") {
  const out = await client.readContract({ address: CONTRACT, functionName: method, args: encArgs });
  console.log(typeof out === "string" ? out : JSON.stringify(out));
} else if (mode === "write") {
  const fees = await client.estimateTransactionFees({ numOfInitialValidators: 3 });
  console.error("feeValue:", fees.feeValue?.toString());
  const hash = await client.writeContract({
    address: CONTRACT,
    functionName: method,
    args: encArgs,
    value: valueWei ? BigInt(valueWei) : 0n,
    fees,
  });
  console.log(hash);
} else {
  console.error("usage: call.mjs <read|write|tx> <method> '<args-json>' [valueWei]");
  process.exit(2);
}
