"""Offline mirror of the JokesLaunchpad bonding-curve math (pure Python).

Mirrors price_at / buy / sell from contracts/jokes_launchpad.py exactly:
  price(supply) = P0 + K * supply
  buy:  tokens = amount // price(supply_before)
  sell: refund = token_amount * price(supply_after_burn)

Run: python3 tests/test_curve_math.py
"""
import sys

P0 = 10**12
K = 10**6


def price_at(supply):
    return P0 + K * supply


def buy(supply, reserve, amount):
    assert amount > 0
    price = price_at(supply)
    assert amount >= price
    tokens = amount // price
    return supply + tokens, reserve + amount, tokens


def sell(supply, reserve, token_amount):
    assert token_amount > 0
    new_supply = supply - token_amount
    assert new_supply >= 0
    refund = token_amount * price_at(new_supply)
    assert reserve >= refund
    return new_supply, reserve - refund, refund


def check(name, cond):
    if not cond:
        print(f"FAIL: {name}")
        sys.exit(1)
    print(f"ok: {name}")


# 1. Initial price.
check("initial price is P0", price_at(0) == P0)

# 2. Buy 0.001 GEN (10**15 wei) at supply 0 -> 1000 tokens at P0.
s, r, t = buy(0, 0, 10**15)
check("buy 0.001 GEN -> 1000 tokens", t == 1000 and s == 1000 and r == 10**15)

# 3. Price rises with supply.
check("price rises linearly", price_at(1000) == P0 + K * 1000)

# 4. Second buy of 0.001 GEN at supply 1000 -> 999 tokens (price 1.001e12).
s2, r2, t2 = buy(s, r, 10**15)
check("second buy -> 999 tokens", t2 == 999 and s2 == 1999)

# 5. Full round trip returns exactly what was paid (minus dust).
#    Sell all 1999 tokens: refund = 1999 * price(0) = 1999 * P0.
_, r3, refund = sell(s2, r2, 1999)
check("sell-all refund == 1999 * P0", refund == 1999 * P0)
check("reserve after sell-all == dust only", r3 == r2 - refund and r3 >= 0)

# 6. Round trip of a single buy: buy 1000, sell 1000 -> exact refund.
s, r, t = buy(0, 0, 10**15)
s, r, refund = sell(s, r, 1000)
check("single round trip exact", refund == 10**15 and s == 0 and r == 0)

# 7. Sell never over-draws the reserve, over a random-ish sequence.
import random

random.seed(42)
s, r = 0, 0
for _ in range(200):
    if random.random() < 0.6 or s == 0:
        amt = random.randint(10**12, 10**16)
        s, r, _ = buy(s, r, amt)
    else:
        amt = random.randint(1, s)
        s, r, _ = sell(s, r, amt)
    assert r >= 0 and s >= 0
check("200 random buy/sell ops keep reserve >= 0", True)

# 8. Dust: a buy below the price of one token is rejected (amount < price).
try:
    buy(0, 0, P0 - 1)
    check("sub-token buy rejected", False)
except AssertionError:
    check("sub-token buy rejected", True)

# 9. Verdict gate mirror.
check(
    "verdict gate",
    (lambda f, o, a: "APPROVED" if f >= 7 and o >= 5 and a == 1 else "REJECTED")(8, 6, 1) == "APPROVED"
    and (lambda f, o, a: "APPROVED" if f >= 7 and o >= 5 and a == 1 else "REJECTED")(6, 9, 1) == "REJECTED"
    and (lambda f, o, a: "APPROVED" if f >= 7 and o >= 5 and a == 1 else "REJECTED")(9, 9, 0) == "REJECTED",
)

print("ALL CURVE TESTS PASSED")
