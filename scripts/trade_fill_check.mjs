#!/usr/bin/env node
// Harness for the steward finding on the Dec 19 resubmission (2026-12-20):
// "Two tabs start buys for the same wallet and token from the same
// balance; one tab reads back after both buys settle. The final
// confirmation for one transaction can report the tokens minted by both
// buys as that transaction's own fill."
//
// The old confirmation did exactly that: TradePanel snapshotted the
// wallet's token balance before the write, then reported the post-
// finalization balance delta (and, for buys, a pre-trade quote) as
// "Bought X" / "Sold Y for Z GEN". A concurrent trade from another tab
// or device lands in the same delta, so one transaction's confirmation
// claimed the other transaction's fill. The same flaw applied to sells
// (GEN delta mixed both refunds).
//
// The fix (frontend-only): the confirmation now states only
// transaction-specific facts — GEN sent (buy) or tokens burned (sell)
// — plus a fresh current-balance snapshot, via buildBuyConfirmation /
// buildSellConfirmation. No balance delta is ever reported as a fill.
// A per-wallet+token cross-tab trade lock (same localStorage pattern as
// the submit lock) serializes same-tab trades as secondary hardening;
// it cannot cover other devices, so the confirmation stays correct
// without it.
//
// This script bundles frontend/src/lib/genlayer.ts with esbuild (the
// module needs import.meta.env defined for config.ts) and checks the
// actual shipped code:
//   (a) the steward scenario reproduced on the OLD delta logic: two
//       concurrent 0.01 GEN buys, one tab reading back after both
//       settle, would have reported the combined mint as its own fill
//   (b) the NEW buy confirmation after the same interleaving: write
//       confirmed + current balance, no fill attribution
//   (c) the NEW sell confirmation after two interleaved sells: tokens
//       sold is exactly the requested amount, no GEN refund from a delta
//   (d) a single buy / single sell confirmation: no fill attribution
//   (e) the trade lock serializes two tabs sharing one localStorage
//       (two separate bundle instances = two tabs)
//   (f) U+0085 audit: every trim/compare of joke text, name, or symbol
//       in trade-adjacent paths uses Python-strip parity; no balance
//       delta remains in TradePanel; GenLayerTransaction carries no
//       return value / output / logs field (so option 1, a tx-specific
//       execution result, is unavailable in genlayer-js 2.2.0)
// Usage: node scripts/trade_fill_check.mjs   (exit 0 = all pass)
import { build } from '/home/hatch/workspace/jokes-launchpad/frontend/node_modules/esbuild/lib/main.js'
import { pathToFileURL } from 'node:url'
import fs from 'node:fs'

// Shared localStorage shim: two bundle instances ("tabs") share one
// store, exactly like two tabs of the same browser profile.
const store = new Map()
globalThis.window = {
  localStorage: {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  },
}

const OUT_A = '/tmp/trade-fill-genlayer-a.bundle.mjs'
const OUT_B = '/tmp/trade-fill-genlayer-b.bundle.mjs'
for (const out of [OUT_A, OUT_B]) {
  await build({
    entryPoints: ['/home/hatch/workspace/jokes-launchpad/frontend/src/lib/genlayer.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: out,
    logLevel: 'silent',
    define: {
      'import.meta.env.VITE_CHAIN_ID': '"61999"',
      'import.meta.env.VITE_CONTRACT_ADDRESS':
        '"0x78D8245F7Ae6449717533BA974a1b50BCcB370B8"',
    },
  })
}
const tabA = await import(pathToFileURL(OUT_A).href + '?tab=a')
const tabB = await import(pathToFileURL(OUT_B).href + '?tab=b')

let failures = 0
function check(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${extra}`}`)
  if (!cond) failures++
}

const GEN = 10n ** 18n
const SYM = 'TEST'

// --- (a) Reproduce the steward scenario on the OLD delta logic ---------
// Two 0.01 GEN buys from balance 0, supply 0. Tab B settles first, tab A
// reads back after BOTH settle. The old code reported b - beforeBalance.
const mintA = tabA.quoteBuy(10n ** 16n, 0n).tokens // 9,950 at supply 0
const supplyAfterA = mintA
const mintB = tabA.quoteBuy(10n ** 16n, supplyAfterA).tokens // fewer: supply moved
const combined = mintA + mintB
check('(a) two 0.01 GEN buys mint different amounts (supply moves)', mintA === 9950n && mintB < mintA && mintB > 0n, `mintA=${mintA} mintB=${mintB}`)
const oldDeltaReport = combined // what the old code would have shown tab A
check(
  '(a) OLD delta logic would attribute the COMBINED mint to one tx',
  oldDeltaReport === combined && oldDeltaReport !== mintA,
  `old report=${oldDeltaReport}, own mint=${mintA}`,
)

// --- (b) NEW buy confirmation after the same interleaving --------------
const buyDetail = tabA.buildBuyConfirmation(10n ** 16n, combined, SYM)
check('(b) new buy confirmation states the write, not a fill', buyDetail.startsWith('Buy confirmed'), buyDetail)
check('(b) new buy confirmation shows GEN sent (tx value, tx-specific)', buyDetail.includes('you sent 0.01 GEN'), buyDetail)
check('(b) new buy confirmation shows the CURRENT balance, labeled as such', buyDetail.includes(`Your current balance is ${combined.toLocaleString('en-US')} $${SYM}`), buyDetail)
check('(b) new buy confirmation never claims the combined mint as its fill', !/Bought [\d,]+/.test(buyDetail), buyDetail)

// --- (c) NEW sell confirmation after two interleaved sells -------------
// Balance 19,890; tab A sells 5,000, tab B sells 5,000; A reads back
// after both settle. The old code reported the GEN delta (both refunds)
// as A's fill. The refund of one 5,000 sell at supply 19,890:
const refundOne = tabA.quoteSell(5000n, 19890n).refund
const refundBoth = refundOne + tabA.quoteSell(5000n, 14890n).refund
check('(c) two interleaved sells refund different amounts', refundOne !== tabA.quoteSell(5000n, 14890n).refund, `r1=${refundOne}`)
const sellDetail = tabA.buildSellConfirmation(5000n, 9890n, SYM)
check('(c) new sell confirmation states the write, not a fill', sellDetail.startsWith('Sell confirmed'), sellDetail)
check('(c) new sell confirmation shows tokens sold = exactly the requested amount', sellDetail.includes('you sold 5,000 $TEST'), sellDetail)
check('(c) new sell confirmation shows the CURRENT balance, labeled as such', sellDetail.includes('Your current balance is 9,890 $TEST'), sellDetail)
check('(c) new sell confirmation shows NO GEN refund figure (delta-polluted)', !/GEN/.test(sellDetail), sellDetail)
check(
  '(c) OLD GEN-delta logic would have reported both refunds as one fill',
  refundBoth !== refundOne,
  `old GEN figure=${refundBoth}, own refund=${refundOne}`,
)

// --- (d) Single buy / single sell: no fill attribution -----------------
const singleBuy = tabA.buildBuyConfirmation(10n ** 16n, 9950n, SYM)
check('(d) single buy: confirmed + current balance, no "Bought X"', singleBuy === 'Buy confirmed — you sent 0.01 GEN. Your current balance is 9,950 $TEST.', singleBuy)
const singleSell = tabA.buildSellConfirmation(100n, 9850n, SYM)
check('(d) single sell: confirmed + current balance, no refund figure', singleSell === 'Sell confirmed — you sold 100 $TEST. Your current balance is 9,850 $TEST.', singleSell)

// --- (e) Trade lock serializes two tabs --------------------------------
const key = tabA.tradeLockKey('0x9480bb0Dc7aAe5b13B239132105083481eE94f8C', 30)
const tokenA = tabA.tryAcquireTradeLock(key)
check('(e) tab A acquires the trade lock', tokenA !== null)
check('(e) tab B cannot acquire the same wallet+token lock while A holds it', tabB.tryAcquireTradeLock(key) === null)
const otherKey = tabA.tradeLockKey('0x9480bb0Dc7aAe5b13B239132105083481eE94f8C', 31)
const otherToken = tabB.tryAcquireTradeLock(otherKey)
check('(e) a different token is a different lock', otherToken !== null)
tabB.releaseTradeLock(otherKey, otherToken)
tabA.releaseTradeLock(key, tokenA)
const tokenB2 = tabB.tryAcquireTradeLock(key)
check('(e) tab B acquires after tab A releases', tokenB2 !== null)
check('(e) releasing a lock you do not own is a no-op (still held check)', (() => {
  tabA.releaseTradeLock(key, 'not-our-token')
  return tabA.tryAcquireTradeLock(key) === null // still held by B
})())
tabB.releaseTradeLock(key, tokenB2)

// --- (f) U+0085 audit + no tx-specific execution result ----------------
check(
  '(f) stripPythonWhitespace strips a leading U+0085 (search/query parity)',
  tabA.stripPythonWhitespace('\u0085$TEST') === '$TEST',
)
check(
  '(f) a U+0085-led search query matches the stored (stripped) symbol',
  tabA.stripPythonWhitespace('\u0085$TEST').toUpperCase() === '$TEST',
)
const tradePanel = fs.readFileSync('/home/hatch/workspace/jokes-launchpad/frontend/src/components/TradePanel.tsx', 'utf8')
check('(f) TradePanel has no balance-delta fill left (buy)', !tradePanel.includes('b - beforeBalance'))
check('(f) TradePanel has no balance-delta fill left (sell)', !tradePanel.includes('g - beforeGen'))
check('(f) TradePanel uses the new confirmation builders', tradePanel.includes('buildBuyConfirmation') && tradePanel.includes('buildSellConfirmation'))
check('(f) TradePanel acquires the trade lock', tradePanel.includes('tryAcquireTradeLock') && tradePanel.includes('releaseTradeLock'))
const submitJoke = fs.readFileSync('/home/hatch/workspace/jokes-launchpad/frontend/src/components/SubmitJoke.tsx', 'utf8')
check('(f) SubmitJoke notice payloads use Python-strip parity (no JS trim on joke text/name)', !submitJoke.includes('jokeText.trim()') && !submitJoke.includes('tokenName.trim()'))
for (const [file, label] of [
  ['frontend/src/components/JokeBoard.tsx', 'JokeBoard search'],
  ['frontend/src/components/TokenCombobox.tsx', 'TokenCombobox search'],
]) {
  const src = fs.readFileSync(`/home/hatch/workspace/jokes-launchpad/${file}`, 'utf8')
  check(`(f) ${label} query uses Python-strip parity (no query.trim())`, !src.includes('query.trim()'))
}
const dts = fs.readFileSync('/home/hatch/workspace/jokes-launchpad/frontend/node_modules/genlayer-js/dist/index-DfwGb6Ff.d.ts', 'utf8')
const txType = dts.slice(dts.indexOf('type GenLayerTransaction = {'), dts.indexOf('type GenLayerTransaction = {') + 4000)
check(
  '(f) GenLayerTransaction (genlayer-js 2.2.0) carries no method return-value / logs field',
  !/returnValue|return_value|\blogs\b|returnData|resultData/.test(txType),
  'a tx-specific execution result is unavailable; the fallback (confirm write + current balance) is the only option',
)
check(
  '(f) the only output-named field is eqBlocksOutputs (consensus equivalence data, not the method return)',
  txType.includes('eqBlocksOutputs?: Hex') && !/output\?: Hex/.test(txType.replace('eqBlocksOutputs?: Hex', '')),
)
check('(f) lib exports the new trade API', typeof tabA.buildBuyConfirmation === 'function' && typeof tabA.buildSellConfirmation === 'function' && typeof tabA.tradeLockKey === 'function' && typeof tabA.waitForTradeLock === 'function')

console.log(failures === 0 ? '\nAll checks PASS.' : `\n${failures} check(s) FAILED.`)
process.exit(failures === 0 ? 0 : 1)
