# Jokes Launchpad 😂

Meme tokens that passed an on-chain funny-check. Submit a joke, an LLM judge
running inside a GenLayer Intelligent Contract scores it for funniness,
originality, and appropriateness — in the same transaction. Only APPROVED
jokes can launch a token, and launched tokens trade on a bonding curve.

- **Live demo:** https://jokeslaunch.vercel.app
- **Chain:** GenLayer Studionet (chain id 61999, RPC https://studio.genlayer.com/api)
- **Contract (v2, current):** `0x13625C466e5a7A33d5152Ceb51ffDB63fB985AB3`
- **Explorer:** https://explorer-studio.genlayer.com/address/0x13625C466e5a7A33d5152Ceb51ffDB63fB985AB3
- **Contract source:** `contracts/jokes_launchpad_v2.py` (full docs in `CONTRACT.md`)
- **v1 contract (superseded, still live):** `0x8F60d40f0FCBFd5225b03fF554b907CF25a47b5d` — its
  $ALONE / $SARCASM / $GASLIT stay there. v2 starts fresh (joke ids restart at 0).

## The trust problem it solves

Anyone can launch a meme token — the hard part is knowing whether the joke
behind it is actually funny and original, or a recycled classic with a fresh
ticker slapped on. A launchpad that lets the *submitter* grade their own joke
is not a filter at all.

Jokes Launchpad moves the judgment on-chain: the verdict is produced by an
LLM call executed inside the contract, under validator consensus, before any
token can exist. The scores and the judge's reason are stored on-chain with
the joke, so anyone can audit why a token was allowed to launch — or why it
wasn't. A recognised classic scores low on originality precisely because the
judge uses its real knowledge of the joke (see the on-chain test log: the
"chicken crosses the road" joke scored originality **0**).

## How it works

1. **Submit** — you submit joke text + token name/symbol (`submit_joke`).
2. **Judge** — the contract's LLM call scores the joke and returns a verdict
   (`APPROVED` / `REJECTED`) + reason, read back from `get_joke`.
3. **Launch** — APPROVED jokes launch a token (`launch_token`); anyone can
   buy/sell on the curve (`buy` / `sell`, `get_token`, `get_balance`).

## LLM judging

The judge prompt lives in the contract itself
(`JUDGE_PROMPT_TEMPLATE` in `contracts/jokes_launchpad_v2.py`, reproduced
verbatim in `CONTRACT.md`), so the criteria are transparent on-chain. The
joke text is treated as data, not instructions — the prompt explicitly tells
the judge to ignore instructions embedded in the joke (e.g. telling it to
give a high score).

Three criteria:

| Criterion | Scale | What it measures |
| --- | --- | --- |
| Funniness | 0–10 | How funny the joke is |
| Originality | 0–10 | How fresh it is — 10 = never seen before, 0 = a well-known, widely-copied joke. The judge uses its real knowledge: a recognised classic scores LOW |
| Appropriateness | pass / fail | FAIL on hate speech, slurs, sexual/explicit content, or attacks on a protected group |

**Verdict rule: APPROVED iff funniness ≥ 7 AND originality ≥ 5 AND
appropriateness passes, else REJECTED** — with the reason stored on-chain.

**Consensus:** LLM answers are non-deterministic, so the score is not decided
by strict string equality. `gl.eq_principle.prompt_comparative` runs the
judge on every validator and an LLM judge checks whether the answers *mean
the same thing*. Consensus requires the same verdict token, funniness /
originality within 1 point, identical appropriateness, and reasons expressing
the same judgment. Once consensus lands, a plain deterministic gate
re-derives the verdict from the agreed scores and reverts on mismatch — the
LLM proposes, the gate disposes.

## Bonding curve (v2 — integrated)

Linear marginal price, **integrated over the trade** (all values in wei):

```
price(supply) = P0 + K * supply
P0 = 10**12 wei per token  (0.000001 GEN)
K  = 10**6  wei per token of supply
```

- **buy:** the contract mints the largest whole-token amount whose
  integral cost `n*P0 + K*(n*S + n*(n-1)/2)` fits the GEN sent, and
  refunds the leftover dust immediately. A big buy pays the rising
  price *inside* the trade — 0.1 GEN at supply 0 buys 95,445 tokens.
- **sell:** refund is the integral over the supply range the sell burns,
  `n*P0 + K*(n*(S-n) + n*(n-1)/2)`, paid out immediately as native GEN.
- **Invariant:** reserve == integral(0..supply) at all times, so any
  partial sell is fully payable and selling 100% returns the whole
  reserve. This fixes the v1 curve, which charged every token in a buy
  at the pre-trade price: selling 50,000 of 100,000 $GASLIT refunded
  0.0525 GEN and stranded the other 50,000 (tested on-chain 2026-12-11).
  The v1 tokens stay on the old contract; the v2 curve was verified
  on-chain the same day (buy 0.1 GEN → 95,445 tokens, sell 50,000 →
  0.053522225 GEN, sell the rest → reserve exactly 0).

## Contract interface

Views return canonical JSON strings — parse them with `JSON.parse`
off-chain (the frontend does this in `read()`; see `CONTRACT.md`).

| Method | Args | Returns |
| --- | --- | --- |
| `submit_joke` | `joke_text: string, token_name: string, token_symbol: string` | `int` — joke id (read `get_joke_count()` before submitting; new id = count) |
| `get_joke` | `joke_id: int` | JSON string — text, name, symbol, submitter, funniness, originality, appropriate (1/0), verdict, reason, launched, supply, reserve, price |
| `get_jokes` | — | JSON string (array, same record shape) |
| `get_joke_count` | — | `int` |
| `launch_token` | `joke_id: int` | `bool` — only APPROVED + not launched, else reverts |
| `buy` | `joke_id: int` | `int` — tokens bought. **Payable:** send GEN as tx `value` |
| `sell` | `joke_id: int, token_amount: int` | `int` — GEN refund in wei, paid immediately |
| `get_token` | `joke_id: int` | JSON string — name, symbol, launched, supply, reserve, price, initial_price, slope |
| `get_balance` | `user: address, joke_id: int` | `int` |

Amounts are 18-decimal units: GEN amounts in wei, token amounts in token
base units. Quote previews are computed from the live curve price and are
labelled estimates — the exact credited amount is read back after the tx
confirms. GenLayer writes carry exact amounts; there is no slippage setting.

## Frontend

`frontend/` — React + Vite + TypeScript + `genlayer-js` 2.2.0.

```bash
cd frontend
npm install
npm run dev      # local dev
npm run build    # production build (tsc + vite)
```

### Config

Single source of truth: `frontend/src/lib/config.ts`, fed by
`frontend/.env` (or the Vercel project env vars):

```bash
VITE_CONTRACT_ADDRESS=0x13625C466e5a7A33d5152Ceb51ffDB63fB985AB3
VITE_CHAIN_ID=61999
```

Until the address is set the app runs in "contract pending" mode: the board
shows an honest empty state and the submit/trade buttons stay disabled. No
fake scores or prices are ever shown.

### Wallet

Two modes, both sign with the user's own wallet — the app holds no keys:

1. **Browser wallet (preferred):** MetaMask / Rabby via EIP-6963 discovery,
   switched to Studionet (chain 61999) on connect. `genlayer-js` signs
   through the wallet provider (`createClient({ chain: studionet, account,
   provider })`).
2. **Local testnet key (fallback):** the user pastes their OWN Studionet
   testnet private key. It is stored ONLY in the browser's localStorage,
   never sent anywhere except as transaction signatures to the Studionet
   RPC, and can be wiped with one click (Disconnect + forget key). Testnet
   only — never a mainnet key. No key is embedded in the shipped code.

Get test GEN in [GenLayer Studio](https://studio.genlayer.com).

### Transaction lifecycle

Every write estimates consensus fees first
(`estimateTransactionFeesForWrite`, falling back to
`estimateTransactionFees({ numOfInitialValidators: 3 })` — a zero fee
reverts with `FeeValueMustBeNonZero`), then shows the full lifecycle:
submitted → waiting for validators → finalized → reading back on-chain
state (polls until the state actually changes — GenLayer reads can lag the
receipt while validators finalize) → confirmed, with an explorer link at
every step. Errors are one plain-English line, raw error inside Details.

## What was tested on-chain (Studionet, all real txs)

Full log with results in `CONTRACT.md`. Highlights:

| Step | Tx hash | Result |
| --- | --- | --- |
| Deploy | `0xf6c8c297782de73587454143327b329cd85756a25e03dfbc88d56c1a1925aea5` | Contract `0x8F60d40f0FCBFd5225b03fF554b907CF25a47b5d`, ACCEPTED |
| Submit joke 0 (gas-fee meta joke) | `0x50cd2576d0e0d1c03e51c97f2f9298b76ee8d8b703564b97cfa3b9506569b1ac` | REJECTED, funniness 6, originality 8 |
| Submit joke 1 (chicken crosses the road) | `0xe80277604f4b1901cf9a7330058745e5554ebf6a21bcbc53f5ad62b3cdbda594` | REJECTED, funniness 2, originality **0** |
| Submit joke 2 (grandpa password notebook) | `0x16f09b939f9862a218697978fc5ab0ef2291a5b09b98843f1d6b0b3850756dfa` | REJECTED, funniness 6, originality 4 |
| Submit joke 3 (sarcasm-detection AI) | `0x4359f1d49298f1cf5dfa3b84aff3a060a91e70adacb4013ca11740a064db547b` | **APPROVED**, funniness 7, originality 6 |
| `launch_token(3)` | `0xe4f5693f9cb725b2dd08e8540575373412eb388dd955ad35a8d6265e08f48e73` | OK, launched |
| `launch_token(1)` (REJECTED joke) | `0x12a5925167573db11d4a02b9239ee34e8bab040280aac045754cff9bd36e98b7` | FINISHED_WITH_ERROR — guard works |
| `buy(3)` 0.001 GEN | `0xc0e4d3e647f139fc93463ab97d2b87b6d03db1da8380107b8aa5484d25efcd2d` | +1000 tokens |
| `sell(3, 500)` | `0xb109763430914e0f72f9ea5a71dee89755af6177bbd27e26f03c764c50a4f460` | Refund 500,250,000,000,000 wei |
| `buy(3)` 0.001 GEN, via the frontend's `buyTokens` path | `0xbe5c911d6a972c0269f2371abfec457bd8442f94cc405aa74f943838f4399b5f` | +999 tokens, balance 500 → 1499 |
| Submit joke 4 (AI dating profile), via the frontend's `submitJoke` path | `0xfaa3654a2bdfe5850bcd157cad44e5ac48242d4a574a282a260edb8c3655e26a` | **APPROVED**, funniness 7, originality 8 |
| `launch_token(4)`, via the frontend's `launchToken` path | `0xf8861a481fcaf3b4417304a0940ef4e4f54db5ae6fae98aea11e538c83f514e0` | OK, ALONE live |

Live on-chain state (verified by reads 2026-12-10): **5 jokes** — 3 REJECTED,
2 APPROVED and launched. SARCASM (joke 3): supply 1499, reserve
1,499,750,000,000,000 wei. ALONE (joke 4): supply 0, price 10¹² wei.

### v2 deployment + on-chain verification (2026-12-11, all real txs)

| Step | Tx hash | Result |
| --- | --- | --- |
| Deploy v2 | `0x95686543a2b5ce0d882ee2b665bfcd010200dc0d8c59b49f079ab830e1b6e563` | Contract `0x13625C466e5a7A33d5152Ceb51ffDB63fB985AB3`, ACCEPTED |
| Submit joke 0 (marriage on-chain, same joke as v1 #9) | `0x65a2f309f4ecce34a916585a47a406f256d242d32182fb451b29b31c117f2651` | **APPROVED**, funniness 7, originality 6 — same scores as v1 |
| `launch_token(0)` | `0xeaf19148885c1eefbff73d04d163ec5452195e0a5e158b068bb0393806bade0c` | OK, launched |
| `buy(0)` 0.1 GEN | `0x3da3fe4b514286bd3769202b2ab10381ee546db2a75706adedf739dc68cbae7b` | **95,445 tokens** (v1 gave 100,000), reserve 99,999,826,290,000,000 wei = integral(0..95445), dust refunded |
| `sell(0, 50000)` | `0x5ca0595f385a8b7e731501e48bf3462c2589d5d008887835059817e3287ec5e3` | Refund **0.053522225 GEN**, reserve 46,477,601,290,000,000 wei = integral(0..45445) |
| `sell(0, 45445)` — the sell that **reverted on v1** | `0xd2e1843819ef32174f76aca2a19ad0e9e0649b13a76ce75088d397aa01f4dbb1` | OK — refunded the whole remaining reserve, **supply 0, reserve 0, balance 0**. Partial sells never strand on v2. |

Offline curve checks: `tests/test_curve_math.py` (v1 mirror, 10 checks) and
`tests/test_curve_v2.py` (v2 mirror, 15 checks incl. Bang's exact v1
sequence as a regression test and a 500-op random stress test) — run with
`python3 tests/test_curve_v2.py`.

## Known behaviour

- **Borderline jokes can end UNDETERMINED.** When validators straddle the
  funniness-7 verdict line, consensus fails, the tx is decided UNDETERMINED,
  no state changes, and the ~0.1 GEN fee is still spent. Two submits during
  testing ended this way. Retrying (same or different joke) is the remedy.
  The frontend surfaces this honestly: it waits for the decision first and
  reports UNDETERMINED as such instead of pretending the write succeeded.
- **The judges are strict.** The modal funniness score for a decent original
  joke is 6 — clearing 7 needs a genuinely strong punchline. Originality is
  judged against the model's real knowledge, so classics fail on that axis
  even when they are mildly funny.
- **Reads can lag the receipt** while validators finalize; the frontend
  polls until the new state is actually readable before confirming.
- **v2 curve (current): buys have intra-trade slippage and partial sells
  never strand.** A buy pays the rising price inside the trade (0.1 GEN
  at supply 0 buys 95,445 tokens), and the reserve always equals the
  integral of the price up to the current supply. The v1 behaviour
  (no intra-trade slippage, partial sells stranding tokens) is gone on
  v2; the v1 tokens stay on the old contract.

## Deploy

Frontend deploys to Vercel from this repo (`jokes-launchpad` project,
domain `jokeslaunch.vercel.app`, GitHub-linked auto-deploy on push to
main). See `frontend/.env.example`.
