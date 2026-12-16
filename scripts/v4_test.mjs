#!/usr/bin/env node
// On-chain verification for the v4 text-only duplicate rule.
// Two vault wallets (burner 0x9480…, agent 0xca78…), keys never leave the
// aa vault; signing goes through sign_legacy_tx.py / sign_agent_tx.py.
// Usage: CONTRACT_ADDRESS=0x... node scripts/v4_test.mjs
// Tests: (a) fresh submit judges normally; (b) SAME TEXT with a
// DIFFERENT name and symbol, same wallet, is rejected and the count
// stays; (c) same text from a DIFFERENT wallet is also rejected;
// (d) a DIFFERENT TEXT with the SAME name and symbol is ACCEPTED
// (the behaviour Bang explicitly wants). Plus is_duplicate(text) view
// checks. Prints a JSON summary at the end.
import { execFileSync } from "node:child_process";
import { createClient } from "/home/hatch/workspace/ethpq/keccak/keccak-proving-pnp-tools/node_modules/genlayer-js/dist/index.js";
import { studionet } from "/home/hatch/workspace/ethpq/keccak/keccak-proving-pnp-tools/node_modules/genlayer-js/dist/chains/index.js";
import { toAccount } from "/home/hatch/workspace/ethpq/keccak/keccak-proving-pnp-tools/node_modules/viem/_esm/accounts/index.js";

const CONTRACT = process.env.CONTRACT_ADDRESS;
if (!CONTRACT) {
  console.error("CONTRACT_ADDRESS env required");
  process.exit(2);
}
const SIGN_HELPER = "/home/hatch/workspace/airdrop-agent/.venv/bin/python";

function signer(script) {
  return (tx) => {
    const req = {
      nonce: tx.nonce?.toString() ?? "0",
      gasPrice: tx.gasPrice?.toString() ?? "0",
      gas: tx.gas?.toString() ?? "500000",
      to: tx.to,
      value: tx.value?.toString() ?? "0",
      data: tx.data ?? "0x",
      chainId: (tx.chainId ?? tx.chain?.id ?? 61999).toString(),
    };
    const out = execFileSync(SIGN_HELPER, [script], {
      input: JSON.stringify(req),
      encoding: "utf8",
      timeout: 120000,
    });
    return JSON.parse(out).raw;
  };
}

const burner = toAccount({
  address: "0x9480bb0Dc7aAe5b13B239132105083481eE94f8C",
  async signTransaction(tx) {
    return signer("/home/hatch/workspace/genlayer/sign_legacy_tx.py")(tx);
  },
});
const agent = toAccount({
  address: "0xca784a21cd131c46B2029315FEe32183D75b6ba8",
  async signTransaction(tx) {
    return signer("/home/hatch/workspace/jokes-launchpad/scripts/sign_agent_tx.py")(tx);
  },
});

const client = createClient({ chain: studionet, account: burner });

async function read(method, args = []) {
  return client.readContract({ address: CONTRACT, functionName: method, args });
}

async function submit(account, label, text, name, symbol) {
  const c = createClient({ chain: studionet, account });
  const fees = await c.estimateTransactionFees({ numOfInitialValidators: 3 });
  const hash = await c.writeContract({
    address: CONTRACT,
    functionName: "submit_joke",
    args: [text, name, symbol],
    fees,
  });
  console.log(`[${label}] submit tx: ${hash}`);
  const decision = await c.waitForDecision({ hash, interval: 5000, retries: 180 });
  console.log(
    `[${label}] decision: status=${decision.statusName ?? decision.status} result=${decision.txExecutionResultName ?? decision.txExecutionResult}`,
  );
  return { hash, decision };
}

const TEXT_A = "My validator went to therapy because every block it proposed got rejected by its own peers, and now it only commits when the group chat agrees.";
const NAME_A = "Therapy Validator";
const SYMBOL_A = "V4DUPTEST";
const NAME_B = "Totally Different Token";
const SYMBOL_B = "V4OTHER";
const TEXT_D = "I asked the bonding curve for a loan and it said sure, but the interest compounds faster than my jokes land at a family dinner.";

const summary = { contract: CONTRACT };

// (a) fresh submit from the burner wallet
const a = await submit(burner, "a/fresh-burner", TEXT_A, NAME_A, SYMBOL_A);
summary.a = { hash: a.hash, status: a.decision.statusName ?? String(a.decision.status), result: a.decision.txExecutionResultName ?? String(a.decision.txExecutionResult) };
const countA = await read("get_joke_count");
const joke0 = await read("get_joke", [0]);
console.log(`[a] joke count after fresh submit: ${countA}`);
console.log(`[a] joke 0: ${joke0}`);
summary.a.count = Number(countA);
summary.a.joke0 = JSON.parse(joke0);
const dupAfter = await read("is_duplicate", [TEXT_A]);
console.log(`[a] is_duplicate(text A) after fresh submit: ${dupAfter}`);
summary.a.isDuplicate = dupAfter;

// (b) SAME TEXT, DIFFERENT name and symbol, SAME wallet — must reject
const b = await submit(burner, "b/same-text-diff-name-symbol-same-wallet", TEXT_A, NAME_B, SYMBOL_B);
summary.b = { hash: b.hash, status: b.decision.statusName ?? String(b.decision.status), result: b.decision.txExecutionResultName ?? String(b.decision.txExecutionResult) };
const countB = await read("get_joke_count");
console.log(`[b] joke count after same-text duplicate: ${countB}`);
summary.b.count = Number(countB);

// (c) SAME TEXT, DIFFERENT wallet (agent) — must also reject
const cc = await submit(agent, "c/same-text-diff-wallet", TEXT_A, NAME_B, SYMBOL_B);
summary.c = { hash: cc.hash, status: cc.decision.statusName ?? String(cc.decision.status), result: cc.decision.txExecutionResultName ?? String(cc.decision.txExecutionResult) };
const countC = await read("get_joke_count");
console.log(`[c] joke count after different-wallet duplicate: ${countC}`);
summary.c.count = Number(countC);

// (d) DIFFERENT TEXT, SAME name and symbol as (a) — must be ACCEPTED
const d = await submit(burner, "d/diff-text-same-name-symbol", TEXT_D, NAME_A, SYMBOL_A);
summary.d = { hash: d.hash, status: d.decision.statusName ?? String(d.decision.status), result: d.decision.txExecutionResultName ?? String(d.decision.txExecutionResult) };
const countD = await read("get_joke_count");
const joke1 = await read("get_joke", [1]);
console.log(`[d] joke count after different-text same-name-symbol submit: ${countD}`);
console.log(`[d] joke 1: ${joke1}`);
summary.d.count = Number(countD);
summary.d.joke1 = JSON.parse(joke1);
const dupD = await read("is_duplicate", [TEXT_D]);
console.log(`[d] is_duplicate(text D) after submit: ${dupD}`);
summary.d.isDuplicate = dupD;
const dupUnseen = await read("is_duplicate", ["A joke nobody has ever submitted, about a toaster that files taxes."]);
console.log(`[d] is_duplicate(unseen text): ${dupUnseen}`);
summary.d.isDuplicateUnseen = dupUnseen;

console.log("SUMMARY " + JSON.stringify(summary, null, 2));
