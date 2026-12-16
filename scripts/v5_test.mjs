#!/usr/bin/env node
// On-chain verification for the v5 submitter-only launch rule.
// Two vault wallets (burner 0x9480…, agent 0xca78…), keys never leave the
// aa vault; signing goes through sign_legacy_tx.py / sign_agent_tx.py.
// Usage: CONTRACT_ADDRESS=0x... node scripts/v5_test.mjs
// Tests: (a) submit fresh jokes from the burner until TWO are APPROVED
// (judge verdicts are not forced; every attempt is recorded);
// (b) the SUBMITTER launches the first APPROVED joke successfully;
// (c) a DIFFERENT wallet (agent) calling launch_token on the second
// APPROVED-but-unlaunched joke reverts with "only the submitter can
// launch this token" and the joke stays unlaunched (the submitter then
// launches it, so it is not stranded); (d) buy 0.01 GEN works after a
// submitter launch. Prints a JSON summary at the end.
import { execFileSync } from "node:child_process";
import { createClient } from "/home/hatch/workspace/ethpq/keccak/keccak-proving-pnp-tools/node_modules/genlayer-js/dist/index.js";
import { studionet } from "/home/hatch/workspace/ethpq/keccak/keccak-proving-pnp-tools/node_modules/genlayer-js/dist/chains/index.js";
import { toAccount } from "/home/hatch/workspace/ethpq/keccak/keccak-proving-pnp-tools/node_modules/viem/_esm/accounts/index.js";
import { CalldataAddress } from "/home/hatch/workspace/ethpq/keccak/keccak-proving-pnp-tools/node_modules/genlayer-js/dist/chunk-KBLQL6W3.js";

// Address params must be CalldataAddress (20 bytes), NOT plain strings:
// a plain "0x..." string is encoded as a string and never equals a stored
// Address, so get_balance would read 0 even after a successful buy.
function hexToBytes(hex) {
  const h = hex.startsWith("0x") ? hex.slice(2) : hex;
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(2 * i, 2 * i + 2), 16);
  return out;
}
const burnerAddr = new CalldataAddress(hexToBytes("0x9480bb0Dc7aAe5b13B239132105083481eE94f8C"));

const CONTRACT = process.env.CONTRACT_ADDRESS;
if (!CONTRACT) {
  console.error("CONTRACT_ADDRESS env required");
  process.exit(2);
}
const SIGN_HELPER = "/home/hatch/workspace/airdrop-agent/.venv/bin/python";
const BURNER_ADDR = "0x9480bb0Dc7aAe5b13B239132105083481eE94f8C";
const AGENT_ADDR = "0xca784a21cd131c46B2029315FEe32183D75b6ba8";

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
  address: BURNER_ADDR,
  async signTransaction(tx) {
    return signer("/home/hatch/workspace/genlayer/sign_legacy_tx.py")(tx);
  },
});
const agent = toAccount({
  address: AGENT_ADDR,
  async signTransaction(tx) {
    return signer("/home/hatch/workspace/jokes-launchpad/scripts/sign_agent_tx.py")(tx);
  },
});

const burnerClient = createClient({ chain: studionet, account: burner });
const agentClient = createClient({ chain: studionet, account: agent });

async function read(method, args = []) {
  return burnerClient.readContract({ address: CONTRACT, functionName: method, args });
}

async function write(account, client, label, method, args, value = 0n) {
  const fees = await client.estimateTransactionFees({ numOfInitialValidators: 3 });
  const hash = await client.writeContract({
    address: CONTRACT,
    functionName: method,
    args,
    fees,
    ...(value > 0n ? { value } : {}),
  });
  console.log(`[${label}] ${method} tx: ${hash}`);
  const decision = await client.waitForDecision({ hash, interval: 5000, retries: 180 });
  console.log(
    `[${label}] decision: status=${decision.statusName ?? decision.status} result=${decision.txExecutionResultName ?? decision.txExecutionResult}`,
  );
  return { hash, decision };
}

async function submit(account, client, label, text, name, symbol) {
  return write(account, client, label, "submit_joke", [text, name, symbol]);
}

// Find our newly appended joke by scanning [before, after) and matching
// text + submitter (concurrent appends from other wallets interleave
// ids, so count-before-submit alone is not attribution).
async function findOurs(before, after, text) {
  for (let id = before; id < after; id++) {
    try {
      const raw = await read("get_joke", [id]);
      const j = JSON.parse(raw);
      if (j.joke_text === text && j.submitter.toLowerCase() === BURNER_ADDR.toLowerCase()) {
        return j;
      }
    } catch {
      /* not yet readable; skip */
    }
  }
  return null;
}

const CANDIDATES = [
  { text: "My ojek driver knows my home address, my office, and my ex's house, but he still asks 'mau ke mana, mas?' every single morning like it is our first date.", name: "Ojek Memory", symbol: "V5OJEK" },
  { text: "I told my smart fridge to order milk when I run out, and now it judges me every time I open the door at 2 a.m. looking for ice cream.", name: "Judgy Fridge", symbol: "V5FRIDGE" },
  { text: "The office air conditioner has two settings: arctic expedition and broken, and my manager calls this climate control.", name: "Climate Control", symbol: "V5AC" },
  { text: "I bought a gym membership to get healthy, and now the only muscle I exercise is the one that swipes my card every month.", name: "Cardio Card", symbol: "V5GYM" },
  { text: "My cat sits on my keyboard during every video call, and my boss thinks I type in a secret language only cats understand.", name: "Cat Keyboard", symbol: "V5CAT" },
  { text: "The barber asked how I want my hair, I said 'like a rich man', and he gave me the same cut but charged me double.", name: "Rich Man Cut", symbol: "V5BARBER" },
  { text: "I asked the bank for a loan and they asked for my salary slip, my house deed, and my firstborn, then offered me a credit card with a picture of a beach.", name: "Beach Credit", symbol: "V5BANK" },
  { text: "My neighbour's rooster wakes me at 4 a.m. every day, and I have started setting my alarm for 3:55 just so I can pretend I woke up first.", name: "Rooster Alarm", symbol: "V5ROOSTER" },
  { text: "The photocopier at work only jams when the deadline is in five minutes, which I am convinced is its way of asking for a promotion.", name: "Promotion Copier", symbol: "V5COPY" },
  { text: "I ordered a salad to be healthy and the delivery rider brought it with three packs of sambal, because even he did not believe my life choices.", name: "Sambal Salad", symbol: "V5SALAD" },
  { text: "My phone's battery dies at 2 percent and my charger is always in the other room, so my fitness routine is mostly sprinting to an outlet.", name: "Outlet Sprint", symbol: "V5PHONE" },
  { text: "The elevator in my building plays soft music while it is stuck between floors, like it is trying to calm down the people it kidnapped.", name: "Kidnap Elevator", symbol: "V5LIFT" },
];

const summary = { contract: CONTRACT };

// Make sure the agent wallet can pay the launch-attempt fee.
try {
  const agentBal = await agentClient.getBalance({ address: AGENT_ADDR });
  console.log(`[setup] agent GEN balance: ${agentBal}`);
  summary.agentBalance = agentBal.toString();
} catch (e) {
  console.log(`[setup] could not read agent balance: ${e.message}`);
}

// (a) submit fresh jokes from the burner until TWO are APPROVED.
const approved = [];
const attempts = [];
for (let i = 0; i < CANDIDATES.length && approved.length < 2; i++) {
  const c = CANDIDATES[i];
  const before = Number(await read("get_joke_count"));
  const s = await submit(burner, burnerClient, `a/submit-${i}`, c.text, c.name, c.symbol);
  const after = Number(await read("get_joke_count"));
  let joke = await findOurs(before, after, c.text);
  let attempt = { index: i, text: c.text, name: c.name, symbol: c.symbol, hash: s.hash, countBefore: before, countAfter: after };
  if (!joke) {
    // Consensus failure: no record appended. Resubmit once verbatim.
    console.log(`[a/submit-${i}] no record appended (consensus failure?) — resubmitting verbatim once`);
    attempt.consensusFailed = true;
    const before2 = Number(await read("get_joke_count"));
    const s2 = await submit(burner, burnerClient, `a/resubmit-${i}`, c.text, c.name, c.symbol);
    const after2 = Number(await read("get_joke_count"));
    joke = await findOurs(before2, after2, c.text);
    attempt.resubmitHash = s2.hash;
    attempt.countBeforeResubmit = before2;
    attempt.countAfterResubmit = after2;
  }
  if (joke) {
    attempt.jokeId = joke.joke_id;
    attempt.verdict = joke.verdict;
    attempt.funny = joke.funniness;
    attempt.originality = joke.originality;
    console.log(`[a/submit-${i}] joke ${joke.joke_id}: ${joke.verdict} ${joke.funniness}/${joke.originality}`);
    if (joke.verdict === "APPROVED") approved.push(joke);
  } else {
    attempt.verdict = "NO_RECORD";
    console.log(`[a/submit-${i}] still no record after resubmit — skipping`);
  }
  attempts.push(attempt);
}
summary.a = { attempts, approvedIds: approved.map((j) => j.joke_id) };
if (approved.length < 2) {
  console.log(`SUMMARY ${JSON.stringify(summary, null, 2)}`);
  console.error(`Only ${approved.length} APPROVED joke(s) after ${attempts.length} attempts — cannot run (b)/(c). Stopping.`);
  process.exit(3);
}

// (b) the SUBMITTER launches the first APPROVED joke.
const first = approved[0];
const b = await write(burner, burnerClient, "b/submitter-launch", "launch_token", [first.joke_id]);
const firstAfter = JSON.parse(await read("get_joke", [first.joke_id]));
console.log(`[b] joke ${first.joke_id} launched after submitter launch: ${firstAfter.launched}`);
summary.b = { jokeId: first.joke_id, hash: b.hash, status: b.decision.statusName ?? String(b.decision.status), result: b.decision.txExecutionResultName ?? String(b.decision.txExecutionResult), launched: firstAfter.launched };

// (c) a DIFFERENT wallet (agent) launches the second APPROVED joke — must revert.
const second = approved[1];
const c = await write(agent, agentClient, "c/non-submitter-launch", "launch_token", [second.joke_id]);
const secondAfter = JSON.parse(await read("get_joke", [second.joke_id]));
console.log(`[c] joke ${second.joke_id} launched after non-submitter launch attempt: ${secondAfter.launched}`);
summary.c = { jokeId: second.joke_id, hash: c.hash, status: c.decision.statusName ?? String(c.decision.status), result: c.decision.txExecutionResultName ?? String(c.decision.txExecutionResult), launched: secondAfter.launched };

// The submitter then launches the second joke, so it is not stranded.
const c2 = await write(burner, burnerClient, "c/submitter-launch-second", "launch_token", [second.joke_id]);
const secondAfter2 = JSON.parse(await read("get_joke", [second.joke_id]));
console.log(`[c] joke ${second.joke_id} launched after submitter launch: ${secondAfter2.launched}`);
summary.c.submitterLaunchHash = c2.hash;
summary.c.launchedAfterSubmitter = secondAfter2.launched;

// (d) buy 0.01 GEN on the first launched joke (burner).
const balBefore = BigInt(await read("get_balance", [burnerAddr, first.joke_id]));
const d = await write(burner, burnerClient, "d/buy-after-launch", "buy", [first.joke_id], 10n ** 16n);
const balAfter = BigInt(await read("get_balance", [burnerAddr, first.joke_id]));
const jokeAfterBuy = JSON.parse(await read("get_joke", [first.joke_id]));
console.log(`[d] bought tokens: balance ${balBefore} -> ${balAfter}, supply ${jokeAfterBuy.supply}, reserve ${jokeAfterBuy.reserve}`);
summary.d = { jokeId: first.joke_id, hash: d.hash, status: d.decision.statusName ?? String(d.decision.status), result: d.decision.txExecutionResultName ?? String(d.decision.txExecutionResult), tokensBefore: balBefore.toString(), tokensAfter: balAfter.toString(), supply: jokeAfterBuy.supply, reserve: jokeAfterBuy.reserve };

console.log("SUMMARY " + JSON.stringify(summary, null, 2));
