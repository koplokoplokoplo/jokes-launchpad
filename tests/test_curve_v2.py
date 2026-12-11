"""Offline mirror of the v0.2.0 integrated-curve math (pure Python).

Mirrors cost_to_buy / refund_for_sell / max_affordable from
contracts/jokes_launchpad_v2.py exactly:
  price(supply) = P0 + K * supply
  buy:  n = max with cost(n) <= amount, cost(n) = n*P0 + K*(n*S + n*(n-1)/2),
        dust (amount - cost) refunded, reserve += cost
  sell: refund(n) = n*P0 + K*(n*(S-n) + n*(n-1)/2)
  invariant: reserve == S*P0 + K*S*(S-1)/2 always (zero dust by design)

Also reproduces the v1 bug on Bang's exact 2026-12-11 sequence so the
regression is pinned: v1's formulas overdraw, v2's do not.

Run: python3 tests/test_curve_v2.py
"""
import random
import sys

P0 = 10**12
K = 10**6


def price_at(supply):
    return P0 + K * supply


def integral_to(supply):
    return supply * P0 + K * supply * (supply - 1) // 2


def cost_to_buy(supply, n):
    return n * P0 + K * (n * supply + n * (n - 1) // 2)


def refund_for_sell(supply, n):
    return n * P0 + K * (n * (supply - n) + n * (n - 1) // 2)


def max_affordable(supply, amount):
    lo, hi = 0, amount // P0 + 1
    for _ in range(80):
        if lo >= hi:
            break
        mid = (lo + hi + 1) // 2
        if cost_to_buy(supply, mid) <= amount:
            lo = mid
        else:
            hi = mid - 1
    return lo


def buy_v2(supply, reserve, amount):
    assert amount > 0
    n = max_affordable(supply, amount)
    assert n > 0, "amount below price of one token"
    cost = cost_to_buy(supply, n)
    return supply + n, reserve + cost, n, amount - cost


def sell_v2(supply, reserve, n):
    assert 0 < n <= supply
    refund = refund_for_sell(supply, n)
    assert reserve >= refund, "reserve too low"
    return supply - n, reserve - refund, refund


def check(name, cond):
    if not cond:
        print(f"FAIL: {name}")
        sys.exit(1)
    print(f"ok: {name}")


# 0. v1 BUG REPRODUCTION (Bang's exact 2026-12-11 $GASLIT sequence).
#    v1: buy 0.1 GEN -> 100,000 tokens; sell 50,000 -> refund 0.0525 GEN;
#    selling the other 50,000 needs 0.05 GEN > 0.0475 GEN reserve -> revert.
def buy_v1(supply, reserve, amount):
    t = amount // price_at(supply)
    return supply + t, reserve + amount, t


def sell_v1(supply, reserve, n):
    return supply - n, reserve - n * price_at(supply - n), n * price_at(supply - n)


s, r, t = buy_v1(0, 0, 10**17)
s, r, ref = sell_v1(s, r, 50000)
check("v1 repro: first 50k sell refunds 0.0525 GEN", ref == 525 * 10**14 and r == 475 * 10**14)
try:
    sell_v1(s, r, 50000) if r >= 50000 * price_at(0) else (_ for _ in ()).throw(
        AssertionError("reserve too low")
    )
    check("v1 repro: second 50k sell REVERTS (refund > reserve)", False)
except AssertionError:
    check("v1 repro: second 50k sell REVERTS (refund > reserve)", True)

# 1. Same sequence under v2: no stranding, reserve ends at exactly 0.
s, r, n, dust = buy_v2(0, 0, 10**17)
check("v2 buy 0.1 GEN -> 95,445 tokens (integrated, not 100,000)", n == 95445)
check("v2 buy dust is tiny and refunded", 0 <= dust < 10**12 and r == integral_to(s))
s, r, ref = sell_v2(s, r, 50000)
check("v2 sell 50k refunds 0.053522225 GEN", ref == 53522225000000000)
check("v2 reserve still == integral(supply) after partial sell", r == integral_to(s))
s, r, ref2 = sell_v2(s, r, s)
check("v2 sell-all returns the whole remaining reserve", r == 0 and s == 0)

# 2. Small buy: 0.001 GEN -> 999 tokens (v1 gave 1000), dust refunded.
s, r, n, dust = buy_v2(0, 0, 10**15)
check("v2 buy 0.001 GEN -> 999 tokens + dust", n == 999 and dust == 10**15 - cost_to_buy(0, 999))
s, r, ref = sell_v2(s, r, n)
check("v2 small round trip returns cost exactly, reserve 0", ref == cost_to_buy(0, 999) and r == 0)

# 3. Invariant + solvency over 500 random buy/sell ops.
random.seed(7)
s, r = 0, 0
for _ in range(500):
    if random.random() < 0.5 or s == 0:
        amt = random.randint(10**12, 10**17)
        s, r, _, _ = buy_v2(s, r, amt)
    else:
        n = random.randint(1, s)
        s, r, _ = sell_v2(s, r, n)
    assert r == integral_to(s) and r >= 0 and s >= 0
check("v2 stress: 500 random ops, reserve == integral always, no overdraft", True)

# 4. max_affordable is exact: cost(n) <= amount < cost(n+1).
for S, amt in [(0, 10**17), (50000, 10**16), (123456, 777 * 10**12)]:
    n = max_affordable(S, amt)
    check(
        f"v2 max_affordable exact at supply {S}",
        cost_to_buy(S, n) <= amt < cost_to_buy(S, n + 1),
    )

# 5. Any partial sell is payable: refund(n) <= reserve for every n <= supply.
s, r, _, _ = buy_v2(0, 0, 10**17)
check(
    "v2 every partial sell of the position is payable",
    all(refund_for_sell(s, n) <= r for n in (1, 100, 50000, s - 1, s)),
)

print("ALL V2 CURVE TESTS PASSED")
