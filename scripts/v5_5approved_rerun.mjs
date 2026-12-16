#!/usr/bin/env node
// 5-joke approved-rerun on contract v5, burner wallet only.
// Reuses joke texts that were APPROVED on v2/v4 (verbatim), resubmits them
// on the v5 board. For each APPROVED joke EXCEPT the last approved one
// (deliberately left unlaunched), launches it (burner is the submitter)
// and buys 0.01 GEN. Prints a JSON summary at the end.
// Usage: CONTRACT_ADDRESS=0x78D8... node scripts/v5_5approved_rerun.mjs
import { execFileSync } from "node:child_process";
import { createClient } from "/home/hatch/workspace/ethpq/keccak/keccak-proving-pnp-tools/node_modules/genlayer-js/dist/index.js";
import { studionet } from "/home/hatch/workspace/ethpq/keccak/keccak-proving-pnp-tools/node_modules/genlayer-js/dist/chains/index.js";
import { toAccount } from "/home/hatch/workspace/ethpq/keccak/keccak-proving-pnp-tools/node_modules/viem/_esm/accounts/index.js";
import { CalldataAddress } from "/home/hatch/workspace/ethpq/keccak/keccak-proving-pnp-tools/node_modules/genlayer-js/dist/chunk-KBLQL6W3.js";

const CONTRACT = process.env.CONTRACT_ADDRESS;
if (!CONTRACT) { console.error("CONTRACT_ADDRESS env required"); process.exit(2); }
const BURNER_ADDR = "0x9480bb0Dc7aAe5b13B239132105083481eE94f8C";
const SIGN_HELPER = "/home/hatch/workspace/airdrop-agent/.venv/bin/python";
const BUY_WEI = 10n ** 16n; // 0.01 GEN

function hexToBytes(hex) {
  const h = hex.startsWith("0x") ? hex.slice(2) : hex;
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(2 * i, 2 * i + 2), 16);
  return out;
}
const burnerAddr = new CalldataAddress(hexToBytes(BURNER_ADDR));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const burner = toAccount({
  address: BURNER_ADDR,
  async signTransaction(tx) {
    const req = {
      nonce: tx.nonce?.toString() ?? "0",
      gasPrice: tx.gasPrice?.toString() ?? "0",
      gas: tx.gas?.toString() ?? "500000",
      to: tx.to,
      value: tx.value?.toString() ?? "0",
      data: tx.data ?? "0x",
      chainId: (tx.chainId ?? tx.chain?.id ?? 61999).toString(),
    };
    const out = execFileSync(SIGN_HELPER, ["/home/hatch/workspace/genlayer/sign_legacy_tx.py"], {
      input: JSON.stringify(req), encoding: "utf8", timeout: 120000,
    });
    return JSON.parse(out).raw;
  },
});
const client = createClient({ chain: studionet, account: burner });

// 5 texts verified APPROVED live on the old contracts, none recorded on
// the v5 board (checked via is_duplicate before submitting). Keep
// verbatim; do not edit wording. TAKEOVER/TENPERCENT failed consensus
// twice on v5 before (never recorded, so still submittable); KOSAN,
// WARTEG and ENVELOPE were unused spares in the 10-joke rerun.
const JOKES = [
  { text: "My cat knocked my mug off the table, stared at the pieces, then sat in the exact spot the mug used to be. I didn't lose a mug. I witnessed a hostile takeover with excellent posture.", name: "Hostile Takeover", symbol: "TAKEOVER", source: "v2 id 15, APPROVED 7/6" },
  { text: "The forecast said 10% chance of rain, so I brought an umbrella, a jacket, and low expectations. It rained exactly on me, personally, like the 10% had my address.", name: "Ten Percent Chance", symbol: "TENPERCENT", source: "v2 id 16, APPROVED 7/8" },
  { text: "My kosan landlord hears a guest's footsteps through two walls and a thunderstorm, but not the leaking pipe I've reported since March. His hearing is a subscription service, and I bought the basic plan.", name: "Kosan Basic Plan", symbol: "KOSAN", source: "v4 id 19, APPROVED 7/8" },
  { text: "The warteg lady knows my order, my payday, and the face I make pretending I can afford chicken. She has no loyalty program — she is the loyalty program, and downgrading to egg gets me judged in silence.", name: "Warteg Loyalty Program", symbol: "WARTEG", source: "v4 id 21, APPROVED 7/8" },
  { text: "Bridging tokens between chains feels like mailing cash to yourself through three countries and praying the envelope learned geography.", name: "Envelope Learned Geography", symbol: "ENVELOPE", source: "v2 id 68, APPROVED 7/8" },
];

async function read(method, args = []) {
  return client.readContract({ address: CONTRACT, functionName: method, args });
}
async function write(label, method, args, value = 0n) {
  const fees = await client.estimateTransactionFees({ numOfInitialValidators: 3 });
  const hash = await client.writeContract({
    address: CONTRACT, functionName: method, args, fees,
    ...(value > 0n ? { value } : {}),
  });
  console.log(`[${label}] ${method} tx: ${hash}`);
  const decision = await client.waitForDecision({ hash, interval: 5000, retries: 180 });
  const status = decision.statusName ?? String(decision.status);
  const result = decision.txExecutionResultName ?? String(decision.txExecutionResult);
  console.log(`[${label}] decision: status=${status} result=${result}`);
  return { hash, status, result };
}

// Find our newly appended joke by scanning [before, after) and matching
// text + submitter (concurrent appends from other wallets interleave
// ids, so count-before-submit alone is not attribution).
async function findOurs(before, after, text) {
  for (let id = before; id < after; id++) {
    try {
      await sleep(1500); // stay under the RPC rate limit
      const raw = await read("get_joke", [id]);
      const j = JSON.parse(raw);
      if (j.joke_text === text && j.submitter.toLowerCase() === BURNER_ADDR.toLowerCase()) return j;
    } catch { /* not yet readable; skip */ }
  }
  return null;
}

const balBefore = await client.getBalance({ address: BURNER_ADDR });
const countBefore = Number(await read("get_joke_count"));
console.log(`board count before: ${countBefore}, burner GEN before: ${(Number(balBefore) / 1e18).toFixed(6)}`);
if (Number(balBefore) < 1e18) {
  console.error("Burner GEN balance too low to run — stopping.");
  process.exit(4);
}

const results = [];
for (let i = 0; i < JOKES.length; i++) {
  const j = JOKES[i];
  const dup = await read("is_duplicate", [j.text]);
  if (String(dup) === "true") {
    console.log(`[${j.symbol}] already a duplicate on v5 — SKIPPING (no spare in this run)`);
    results.push({ n: i + 1, ...j, attempts: [], verdict: "SKIPPED_DUPLICATE" });
    continue;
  }
  const r = { n: i + 1, ...j, attempts: [] };
  console.log(`\n=== #${i + 1} ${j.symbol}: submitting (${j.source}) ===`);
  let joke = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const before = Number(await read("get_joke_count"));
    const w = await write(`${j.symbol}/submit-${attempt}`, "submit_joke", [j.text, j.name, j.symbol]);
    r.attempts.push({ attempt, tx: w.hash, status: w.status, result: w.result });
    const after = Number(await read("get_joke_count"));
    joke = await findOurs(before, after, j.text);
    if (joke) break;
    if (attempt === 1) console.log(`[${j.symbol}] no record appended (consensus failure?) — resubmitting verbatim once`);
  }
  if (joke) {
    r.jokeId = joke.joke_id;
    r.verdict = joke.verdict;
    r.funny = joke.funniness;
    r.originality = joke.originality;
    r.appropriate = joke.appropriate;
    r.reason = joke.reason;
    console.log(`[${j.symbol}] joke ${joke.joke_id}: ${joke.verdict} funny=${joke.funniness} orig=${joke.originality} appr=${joke.appropriate}`);
  } else {
    r.verdict = "NOT_RECORDED";
    console.log(`[${j.symbol}] joke was NOT recorded after attempts`);
  }
  results.push(r);
  console.log(`PROGRESS ${JSON.stringify(r)}`);
}

// Launch + buy for every APPROVED joke EXCEPT the last approved one,
// which is deliberately left unlaunched (Bang's order: exactly one).
const approved = results.filter((r) => r.verdict === "APPROVED");
let held = null;
if (approved.length >= 2) {
  held = approved[approved.length - 1];
  held.heldUnlaunched = true;
  console.log(`\n[HOLD] leaving joke ${held.jokeId} ${held.symbol} APPROVED but UNLAUNCHED (last approved, by choice)`);
} else if (approved.length === 1) {
  console.log("\n[HOLD] only 1 approved — exception cannot apply cleanly; launching it as well");
}
for (const r of approved) {
  if (r === held) continue;
  const lw = await write(`${r.symbol}/launch`, "launch_token", [r.jokeId]);
  r.launch = { tx: lw.hash, status: lw.status, result: lw.result };
  const afterLaunch = JSON.parse(await read("get_joke", [r.jokeId]));
  if (afterLaunch.launched === 1) {
    const balBeforeBuy = BigInt(await read("get_balance", [burnerAddr, r.jokeId]));
    const bw = await write(`${r.symbol}/buy`, "buy", [r.jokeId], BUY_WEI);
    const balAfterBuy = BigInt(await read("get_balance", [burnerAddr, r.jokeId]));
    const jokeAfterBuy = JSON.parse(await read("get_joke", [r.jokeId]));
    r.buy = { tx: bw.hash, status: bw.status, result: bw.result, tokens: (balAfterBuy - balBeforeBuy).toString(), supply: jokeAfterBuy.supply, reserve: jokeAfterBuy.reserve };
    console.log(`[${r.symbol}] bought ${r.buy.tokens} tokens, supply ${jokeAfterBuy.supply}, reserve ${jokeAfterBuy.reserve}`);
  } else {
    r.buy = null;
    console.log(`[${r.symbol}] NOT launched after launch attempt, skipping buy`);
  }
  console.log(`PROGRESS ${JSON.stringify(r)}`);
}
if (held) {
  const check = JSON.parse(await read("get_joke", [held.jokeId]));
  held.heldVerifiedUnlaunched = check.launched === 0;
  console.log(`[HOLD] verified joke ${held.jokeId} launched=${check.launched}`);
}

const balAfter = await client.getBalance({ address: BURNER_ADDR });
const countAfter = Number(await read("get_joke_count"));
const summary = {
  contract: CONTRACT, boardBefore: countBefore, boardAfter: countAfter,
  genBefore: (Number(balBefore) / 1e18).toFixed(6),
  genAfter: (Number(balAfter) / 1e18).toFixed(6),
  genDelta: ((Number(balBefore) - Number(balAfter)) / 1e18).toFixed(6),
  approvedCount: approved.length,
  heldUnlaunched: held ? { jokeId: held.jokeId, symbol: held.symbol, name: held.name } : null,
  results,
};
console.log("\nSUMMARY " + JSON.stringify(summary, null, 2));
