# Jokes Launchpad v2 — decision brief (DEPLOYED 2026-12-11)

**Status:** DEPLOYED and verified on-chain. v2 contract
`0x13625C466e5a7A33d5152Ceb51ffDB63fB985AB3`, deploy tx
`0x95686543a2b5ce0d882ee2b665bfcd010200dc0d8c59b49f079ab830e1b6e563`.
Frontend points at v2 (Vercel env `VITE_CONTRACT_ADDRESS` updated).
Bang reversed his 19:15 WIB "UI warnings only" call at 19:17 WIB
("Buat v2 kontrak, curve diperbaiki") — this is the build he ordered.

**Decision needed from Bang (still open):** rescue the stranded 50,000
$GASLIT on v1 with a ~0.003 GEN buy, or leave it. And: which jokes, if
any, are worth re-submitting on v2 (joke ids restart at 0; re-running
the judge costs ~55 s + ~0.1 GEN fee each and scores may differ)?

## Why this was on the table

On 2026-12-11 Bang tested the live launchpad end-to-end on Studionet and found
the bonding curve is **insolvent for partial sells** — a real contract-design
bug, not a UI issue. Detail pages + FAQ + searchable selector + partial-sell
warnings shipped the same evening (commit `48db9ae`), but the contract itself
was unchanged. That was the open decision from the 18:49 WIB message.
Bang first chose UI warnings only (19:15 WIB), then reversed it (19:17 WIB)
and ordered the v2 build.

## The bug, precisely

v1 contract `0x8F60d40f0FCBFd5225b03fF554b907CF25a47b5d`, curve
`price(supply) = 10^12 + 10^6 * supply` wei:

- **Buy** charges every token at `price(supply_before)` — no integration.
  0.1 GEN at supply 0 → 100,000 tokens, reserve 0.1 GEN.
- **Sell** pays every token at `price(supply_after_burn)`.
  Sell 50,000 → refund 0.0525 GEN, reserve left 0.0475 GEN.
- Sell the other 50,000 → refund 0.05 GEN **> 0.0475 GEN reserve → reverts**
  (Bang tested this directly). Shortfall: **0.0025 GEN**.

Root cause: a buy adds `n * price(S)` to the reserve, but the curve value of
those n tokens is the *integral* `n*P0 + K*(n*S + n*(n-1)/2)` — bigger by
`K*n*(n-1)/2`. The reserve always lags the curve value, so the first partial
seller takes more than their share and the rest strands.

Two things that were wrong in our own docs/tests, corrected here:

- `CONTRACT.md` and the v1 docstring claim "refund <= reserve for any history".
  **False** — Bang's sequence is the counterexample.
- `tests/test_curve_math.py` test 7 ("200 random buy/sell ops keep reserve
  >= 0") passed by luck: its random sequence never hit the pattern. The v2
  test file pins Bang's exact sequence as a regression test.

## Option A — stay on v1, UI warnings only (rejected by Bang 19:17 WIB)

- Cost: 0. Warnings already ship (exact max-sellable math, "Sell all instead").
- Downside: the economics stay broken — every partial seller strands tokens,
  and buys still have no intra-trade slippage (any size executes at the
  pre-trade price, which Bang also found). The launchpad is a demo, but
  its core mechanic misleads anyone who trades in stages.

## Option B — v2: integrated curve (DEPLOYED 2026-12-11)

**Fix:** both buy and sell integrate the price over the supply range they move
through. `reserve == integral(0..supply)` becomes an invariant, so any partial
sell is always payable and selling 100% returns the whole reserve. This also
fixes the no-slippage finding: a big buy now pays the rising price *inside*
the trade.

| | v1 (live) | v2 (deployed, verified on-chain) |
| --- | --- | --- |
| Buy 0.1 GEN at supply 0 | 100,000 tokens | **95,445 tokens**, dust ~0.00000017 GEN refunded |
| Buy 0.001 GEN at supply 0 | 1,000 tokens | **999 tokens** + dust refunded |
| Sell 50,000 of that position | 0.0525 GEN, then stranded | **0.053522225 GEN**, then rest sells exactly, reserve → 0 |
| Sell 100% at once | exact | exact |
| Partial sells | strand tokens | always fully payable |

Verified on-chain 2026-12-11 (contract
`0x13625C466e5a7A33d5152Ceb51ffDB63fB985AB3`, burner): submit of Bang's
$GASLIT joke → APPROVED 7/6 (same scores as v1) → launch → buy 0.1 GEN →
95,445 tokens, reserve 99,999,826,290,000,000 wei → sell 50,000 →
0.053522225 GEN → sell remaining 45,445 → reserve exactly 0. The sell
that reverted on v1 now succeeds. Full tx log in CONTRACT.md.
Offline: `python3 tests/test_curve_v2.py` — 15/15 pass, incl. Bang's exact
sequence, a 500-op random stress test (reserve == integral after every op),
and exactness of the max-affordable binary search. v1 tests still pass
unchanged.

**Deploy hurdle, solved:** the first draft failed Studio schema validation
(`invalid_contract runner malformed`). Bisected to the file header: the
contract must start with exactly two comment lines (version, then the
`# { "Depends": ... }` JSON) followed by `from genlayer import *` — any
extra comment line between Depends and the import breaks compilation.
The deployed file uses the v1-style two-line header, and
`max_affordable` uses a bounded `for _ in range(80)` loop instead of
`while`. See CONTRACT.md "v2 deploy notes" and `scripts/schema_check.mjs`.

**What changed in v2** (`contracts/jokes_launchpad_v2.py`, diff vs v1 is small):

- `buy(joke_id)` (payable, same signature): mints the largest n whose integral
  cost fits the GEN sent, refunds the dust immediately. Binary search, no
  `isqrt` needed (avoids any GenVM stdlib question).
- `sell(joke_id, amount)` (same signature): refund is the integral over
  `[supply-n, supply)`. The `reserve >= refund` check stays as a guard; it
  can no longer trigger on a reachable state.
- Nothing else changes: judge prompt, verdict gate, `launch_token`, views,
  and spot price `price(supply)` are untouched. Method surface is identical,
  so the frontend wiring (reads, writes, `CalldataAddress` handling) works
  as-is.

**What does NOT change / migration consequences:**

- v1 is immutable and stays live. `$ALONE` / `$SARCASM` / `$GASLIT` stay on v1;
  v2 starts empty (joke ids restart at 0). Re-submitting the same jokes means
  re-running the judge (~55 s + ~0.1 GEN fee each) and scores may differ —
  Bang decides which jokes, if any, are worth re-submitting.
- Frontend migration (done, same day): estimate math in
  `frontend/src/lib/genlayer.ts` rewritten to the integrated formulas
  (`quoteBuy` / `quoteSell` / `maxAffordable` / `costToBuy` /
  `refundForSell`); `maxSellable` now trivially returns the whole balance;
  the partial-sell warning UI was removed; CurveInfo + FAQ + detail-page
  chart caption rewritten for v2 (buys *do* move the price inside the
  trade; partial sells never strand); `VITE_CONTRACT_ADDRESS` pointed at
  v2 in `frontend/.env` and in the Vercel project env vars
  (production/preview/development).

**Rejected variant:** integrate only the buy and keep the marginal sell
formula. That is solvent, but selling 100% would return only `S * P0` and
leave `K*S*(S-1)/2` locked in the contract forever — sellers lose the slope
appreciation. Integrating both sides is the clean fix.

## Separate: rescuing the stranded 50,000 $GASLIT on v1

This is independent of v2, on the live v1 contract, and is verified
numerically (not yet executed):

- Bang's v1 position: 50,000 $GASLIT, supply 50,000, reserve 0.0475 GEN.
- A fresh buy of **~0.003 GEN** (by anyone, including Bang) adds 2,857 tokens
  and lifts the reserve to 0.0505 GEN — then selling the 50,000 refunds
  **0.05014285 GEN**. Selling the max sellable of the 2,857 new tokens (356)
  refunds a further 0.00035689 GEN.
- Net: **~0.0505 GEN recovered of the 0.05 GEN at stake**; only 2,501 tokens
  (~0.0025 GEN at floor price) stay stranded. Total recovered across both
  sells: 0.1029997 GEN vs 0.103 GEN paid — essentially whole, minus fees.
- If Bang does the rescue buy himself he should expect the same ~36–55 s
  finalization per write as before. No contract change needed; it is just a
  normal buy + sell on the v1 contract (the live site now points at v2, so
  the rescue would need the v1 address / an old deploy, or a direct call).

## What I need from Bang

1. **Rescue buy on v1: do it?** Only if he wants the 50,000 $GASLIT back
   (~0.0505 GEN for a 0.003 GEN buy). Say the word and I can walk through it
   or he can do it with a direct contract call.
2. **Which jokes to re-submit on v2, if any** (or start fresh)?
