#!/usr/bin/env node
// Live on-chain check for the U+0085 steward finding (2026-12-17):
// Python str.strip() strips a leading U+0085 (NEL) before storage, so a
// joke submitted with a leading U+0085 must be stored WITHOUT it, and the
// duplicate key must match the stripped text. Submits ONE fresh unique
// joke with a leading U+0085 from the burner wallet via the established
// vault signing flow, then reads the stored record back and verifies the
// stored text. No launch, no buy.
// Usage: CONTRACT_ADDRESS=0x78D8245F7Ae6449717533BA974a1b50BCcB370B8 node scripts/u0085_live_check.mjs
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
const BURNER_ADDR = "0x9480bb0Dc7aAe5b13B239132105083481eE94f8C";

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
const client = createClient({ chain: studionet, account: burner });

async function read(method, args = []) {
  return client.readContract({ address: CONTRACT, functionName: method, args });
}

const LED = "\u0085";
const TEXT =
  "My smartwatch counts my steps, my sleep, and my excuses, but it still cannot explain why I walk to the fridge at midnight like it owes me money.";
const NAME = "Midnight Fridge Walk";
const SYMBOL = "U85TEST";
const STRIPPED = TEXT; // TEXT has no leading/trailing whitespace of its own
const LED_TEXT = LED + TEXT;

const summary = { contract: CONTRACT, ledText: LED_TEXT, strippedText: STRIPPED };

// 1. The duplicate key must be identical with and without the U+0085,
//    and the text must not already be recorded.
summary.dupBeforeLed = await read("is_duplicate", [LED_TEXT]);
summary.dupBeforeStripped = await read("is_duplicate", [STRIPPED]);
console.log(`[check] is_duplicate(led)=${summary.dupBeforeLed} is_duplicate(stripped)=${summary.dupBeforeStripped}`);
if (summary.dupBeforeLed || summary.dupBeforeStripped) {
  console.error("Text already recorded on v5 — pick a fresh text. Stopping.");
  process.exit(3);
}

// 2. Submit the U+0085-led text.
async function submitOnce(label) {
  const before = Number(await read("get_joke_count"));
  const fees = await client.estimateTransactionFees({ numOfInitialValidators: 3 });
  const hash = await client.writeContract({
    address: CONTRACT,
    functionName: "submit_joke",
    args: [LED_TEXT, NAME, SYMBOL],
    fees,
  });
  console.log(`[${label}] submit tx: ${hash}`);
  const decision = await client.waitForDecision({ hash, interval: 5000, retries: 180 });
  console.log(
    `[${label}] decision: status=${decision.statusName ?? decision.status} result=${decision.txExecutionResultName ?? decision.txExecutionResult}`,
  );
  const after = Number(await read("get_joke_count"));
  let joke = null;
  for (let id = before; id < after; id++) {
    try {
      const j = JSON.parse(await read("get_joke", [id]));
      if (j.joke_text === STRIPPED && j.submitter.toLowerCase() === BURNER_ADDR.toLowerCase()) {
        joke = j;
        break;
      }
    } catch {
      /* not yet readable; skip */
    }
  }
  return { hash, decision, before, after, joke };
}

let r = await submitOnce("submit");
if (!r.joke) {
  console.log("[submit] no record appended (consensus failure?) — resubmitting verbatim once");
  summary.firstAttempt = { hash: r.hash, status: r.decision.statusName ?? String(r.decision.status) };
  r = await submitOnce("resubmit");
  summary.resubmitHash = r.hash;
}
summary.submitHash = r.hash;
summary.submitStatus = r.decision.statusName ?? String(r.decision.status);
summary.submitResult = r.decision.txExecutionResultName ?? String(r.decision.txExecutionResult);

if (!r.joke) {
  console.log(`SUMMARY ${JSON.stringify(summary, null, 2)}`);
  console.error("No record appended after submit + one verbatim resubmit — consensus failure, not a U+0085 mismatch. Stopping.");
  process.exit(4);
}

// 3. Verify the stored record: text must be the STRIPPED text (no
//    leading U+0085) and the duplicate key must match both forms.
const stored = r.joke.joke_text;
summary.jokeId = r.joke.joke_id;
summary.verdict = r.joke.verdict;
summary.funny = r.joke.funniness;
summary.originality = r.joke.originality;
summary.storedText = stored;
summary.storedFirstCharCode = stored.charCodeAt(0);
summary.storedHasLeadingU0085 = stored.charCodeAt(0) === 0x85;
summary.storedEqualsStripped = stored === STRIPPED;
summary.dupAfterLed = await read("is_duplicate", [LED_TEXT]);
summary.dupAfterStripped = await read("is_duplicate", [STRIPPED]);
console.log(`[verify] joke ${r.joke.joke_id}: verdict=${r.joke.verdict} ${r.joke.funniness}/${r.joke.originality}`);
console.log(`[verify] stored text === stripped text: ${summary.storedEqualsStripped}; leading U+0085 in stored text: ${summary.storedHasLeadingU0085}`);
console.log(`[verify] is_duplicate(led)=${summary.dupAfterLed} is_duplicate(stripped)=${summary.dupAfterStripped}`);
console.log(`SUMMARY ${JSON.stringify(summary, null, 2)}`);

const ok =
  summary.storedEqualsStripped &&
  !summary.storedHasLeadingU0085 &&
  summary.dupAfterLed === true &&
  summary.dupAfterStripped === true;
console.log(ok ? "LIVE U+0085 CHECK PASSED" : "LIVE U+0085 CHECK FAILED");
process.exit(ok ? 0 : 1);
