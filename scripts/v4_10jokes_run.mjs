#!/usr/bin/env node
// 10-joke run on contract v4, burner wallet only.
// Submits 10 varied jokes one by one; for each APPROVED joke launches
// the token and buys 0.01 GEN. Prints a JSON summary at the end.
// Usage: CONTRACT_ADDRESS=0x7eE7... node scripts/v4_10jokes_run.mjs
import { execFileSync } from "node:child_process";
import { createClient } from "/home/hatch/workspace/ethpq/keccak/keccak-proving-pnp-tools/node_modules/genlayer-js/dist/index.js";
import { CalldataAddress } from "/home/hatch/workspace/ethpq/keccak/keccak-proving-pnp-tools/node_modules/genlayer-js/dist/chunk-KBLQL6W3.js";
import { studionet } from "/home/hatch/workspace/ethpq/keccak/keccak-proving-pnp-tools/node_modules/genlayer-js/dist/chains/index.js";
import { toAccount } from "/home/hatch/workspace/ethpq/keccak/keccak-proving-pnp-tools/node_modules/viem/_esm/accounts/index.js";

const CONTRACT = process.env.CONTRACT_ADDRESS;
if (!CONTRACT) { console.error("CONTRACT_ADDRESS env required"); process.exit(2); }
const BURNER_ADDR = "0x9480bb0Dc7aAe5b13B239132105083481eE94f8C";
const SIGN_HELPER = "/home/hatch/workspace/airdrop-agent/.venv/bin/python";
const BUY_WEI = 10000000000000000n; // 0.01 GEN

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

const JOKES = [
  { text: "My seed phrase is so secret that even I forgot it, so now my crypto is protected by my own bad memory.", name: "Forgotten Seed", symbol: "MEMVAULT" },
  { text: "I told my plants I would water them every day, and now they have trust issues and a very dry sense of humor.", name: "Thirsty Plants", symbol: "PLANTS" },
  { text: "My calendar invited me to a meeting about meetings, and I declined it by scheduling another meeting.", name: "Meeting Loop", symbol: "MTGLOOP" },
  { text: "My Wi-Fi went down during a video call, so I just stared at my own frozen face and finally understood why people mute me.", name: "Frozen Face", symbol: "FROZEN" },
  { text: "I bought the dip so many times that my portfolio is now a staircase leading straight into the basement.", name: "Dip Stairs", symbol: "DIPSTAIR" },
  { text: "I opened the fridge for the fifth time today, hoping the food had changed its mind about being eaten yesterday.", name: "Fridge Hope", symbol: "FRIDGE" },
  { text: "My boss said to think outside the box, so I moved my desk to the parking lot and now I have great ideas and no Wi-Fi.", name: "Parking Desk", symbol: "PARKDESK" },
  { text: "My password is so strong that the only person who cannot log in to my account is me.", name: "Locked Out", symbol: "LOCKOUT" },
  { text: "I explained gas fees to my grandmother and she said, in her day, the only gas you paid for made the stove work.", name: "Grandma Gas", symbol: "GRANNYGAS" },
  { text: "I started jogging to clear my mind, but my mind just ran alongside me complaining the whole way.", name: "Jogging Mind", symbol: "JOGMIND" },
];

async function read(method, args = []) {
  return client.readContract({ address: CONTRACT, functionName: method, args });
}
async function write(method, args, value = 0n) {
  const fees = await client.estimateTransactionFees({ numOfInitialValidators: 3 });
  const hash = await client.writeContract({ address: CONTRACT, functionName: method, args, value, fees });
  const decision = await client.waitForDecision({ hash, interval: 5000, retries: 180 });
  return { hash, status: decision.statusName ?? String(decision.status), result: decision.txExecutionResultName ?? String(decision.txExecutionResult), decision };
}

const balBefore = await client.getBalance({ address: BURNER_ADDR });
const countBefore = Number(await read("get_joke_count"));
console.log(`board count before: ${countBefore}, burner GEN before: ${(Number(balBefore) / 1e18).toFixed(6)}`);

const results = [];
for (let i = 0; i < JOKES.length; i++) {
  const j = JOKES[i];
  const r = { n: i + 1, ...j, attempts: [] };
  console.log(`\n=== #${i + 1} ${j.symbol}: submitting ===`);
  let jokeId = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const before = Number(await read("get_joke_count"));
    const w = await write("submit_joke", [j.text, j.name, j.symbol]);
    console.log(`[${j.symbol}] attempt ${attempt}: tx ${w.hash} status=${w.status} result=${w.result}`);
    r.attempts.push({ attempt, tx: w.hash, status: w.status, result: w.result });
    const after = Number(await read("get_joke_count"));
    if (after > before) { jokeId = before; break; } // appended at index `before`
    if (w.result === "UNDETERMINED" && attempt === 1) {
      console.log(`[${j.symbol}] consensus failed, resubmitting verbatim once`);
      continue;
    }
    break;
  }
  r.jokeId = jokeId;
  if (jokeId !== null) {
    const joke = JSON.parse(await read("get_joke", [jokeId]));
    r.verdict = joke.verdict;
    r.funny = joke.funniness; r.originality = joke.originality; r.appropriate = joke.appropriate;
    r.reason = joke.reason;
    console.log(`[${j.symbol}] joke ${jokeId}: ${joke.verdict} funny=${joke.funniness} orig=${joke.originality} appr=${joke.appropriate}`);
    if (joke.verdict === "APPROVED") {
      const launchedBefore = joke.launched === 1;
      let launch = null;
      if (!launchedBefore) {
        const lw = await write("launch_token", [jokeId]);
        console.log(`[${j.symbol}] launch tx ${lw.hash} status=${lw.status} result=${lw.result}`);
        launch = { tx: lw.hash, status: lw.status, result: lw.result, alreadyLaunchedByOther: false };
      }
      const afterLaunch = JSON.parse(await read("get_joke", [jokeId]));
      if (afterLaunch.launched === 1) {
        if (launchedBefore) launch = { tx: null, note: "already launched before our attempt" };
        else if (launch && launch.result !== "FINISHED_WITH_RETURN" && launch.result !== "ACCEPTED") launch.alreadyLaunchedByOther = true;
        const bw = await write("buy", [jokeId], BUY_WEI);
        console.log(`[${j.symbol}] buy tx ${bw.hash} status=${bw.status} result=${bw.result}`);
        r.buy = { tx: bw.hash, status: bw.status, result: bw.result, tokens: null };
      } else {
        r.buy = null;
        console.log(`[${j.symbol}] NOT launched after launch attempt, skipping buy`);
      }
      r.launch = launch;
      // token balance: address params need CalldataAddress encoding
      try {
        const h = BURNER_ADDR.slice(2);
        const bytes = new Uint8Array(h.length / 2);
        for (let k = 0; k < bytes.length; k++) bytes[k] = parseInt(h.slice(2 * k, 2 * k + 2), 16);
        const b = await client.readContract({ address: CONTRACT, functionName: "get_balance", args: [new CalldataAddress(bytes), jokeId] });
        if (r.buy) r.buy.tokens = Number(b);
      } catch (e) { console.log(`[${j.symbol}] get_balance read failed: ${e.message}`); }
    }
  } else {
    r.verdict = "NOT_RECORDED";
    console.log(`[${j.symbol}] joke was NOT recorded after attempts`);
  }
  results.push(r);
  console.log(`PROGRESS ${JSON.stringify(r)}`);
}

const balAfter = await client.getBalance({ address: BURNER_ADDR });
const countAfter = Number(await read("get_joke_count"));
const summary = {
  contract: CONTRACT, boardBefore: countBefore, boardAfter: countAfter,
  genBefore: (Number(balBefore) / 1e18).toFixed(6),
  genAfter: (Number(balAfter) / 1e18).toFixed(6),
  genDelta: ((Number(balBefore) - Number(balAfter)) / 1e18).toFixed(6),
  results,
};
console.log("\nSUMMARY " + JSON.stringify(summary, null, 2));
