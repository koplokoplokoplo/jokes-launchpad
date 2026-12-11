# Jokes Launchpad v2 — decision brief (DEPLOYED 2026-12-11)

**Status:** DEPLOYED and verified on-chain. v2 contract
`0x13625C466e5a7A33d5152Ceb51ffDB63fB985AB3`, deploy tx
`0x95686543a2b5ce0d882ee2b665bfcd010200dc0d8c59b49f079ab830e1b6e563`.
Frontend points at v2 (Vercel env `VITE_CONTRACT_ADDRESS` updated).
Bang reversed his 19:15 WIB "UI warnings only" call at 19:17 WIB
("Buat v2 kontrak, curve diperbaiki") — this is the build he ordered.

**Decided by Bang 2026-12-11 21:53 WIB ("lupain aja, buat token2 baru
baru dulu"):** do NOT re-submit the old v1 jokes to v2. v2 starts fresh
with new jokes only. The v1 $GASLIT rescue was cancelled by Bang at
21:50 WIB — the 50,000 can stay lost.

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

**Status: CANCELLED by Bang 2026-12-11 21:50 WIB — "gak perlu itu dari
wallet tsb, gpp ilang juga".** The 50,000 $GASLIT stays stranded in his
Rabby; no sell. The burner top-up buy below is already spent (0.003 GEN);
the burner holds 2,857 $GASLIT on v1, also effectively stranded — fine,
testnet dust. The /rescue-v1 page stays live but unused.
Bang approved the rescue at 21:20 WIB ("Ya, rescue 50.000 $GASLIT di v1"),
then cancelled it at 21:50 WIB.

- Burner buy executed on v1: 0.003 GEN, tx
  `0xb7da8fcb6db25eeff837bbedf287b690b69bd3e259a59102d15c9ba989e0b0ff`
  (status 5, FINISHED_WITH_RETURN). Verified live right after: supply
  52,857, reserve 0.0505 GEN, burner balance 2,857 $GASLIT — exactly as
  designed. The buy was done by the burner (profile 941) so Bang only
  needs one signature, for the sell.
- The sell must be signed by the holder — Bang's Rabby
  `0xEd10…772C` — the app never sees a key. Signing path:
  **https://jokeslaunch.vercel.app/rescue-v1** (commit 1cadb69), a
  dedicated page that reads the v1 contract only, shows the v1-formula
  refund, and sells the whole balance in one tx. The old v1 preview
  deployment could not serve this: it sits behind Vercel SSO login.
  The live board stays on v2 and is unaffected.
- Expected sell: 50,000 $GASLIT → **0.05014285 GEN** refund (v1
  formula: 50,000 × price(2,857)). After it: supply 2,857, reserve
  0.00035715 GEN. The burner's 2,857 tokens stay on v1 (only 356 of
  them are still sellable; not worth a tx — left behind).
- Net for Bang: **~0.0505 GEN recovered of the 0.05 GEN at stake**; only
  2,501 tokens (~0.0025 GEN at floor price) stay stranded.

## What I need from Bang

Nothing open on Jokes — v2 is live, the rescue is cancelled, and the
old jokes stay on v1 by his decision. New jokes on v2 whenever he
wants them.
