#!/usr/bin/env node
// Live on-chain verification for the trade-fill fix (steward finding,
// Dec 19 resubmission). Runs a REAL buy (0.01 GEN) and a REAL sell
// (100 tokens) on the already-launched v5 token $V5OJEK (joke 0) from
// the burner wallet via the repo's vault signing path (scripts/call.mjs),
// waits for finalization, reads the fresh balance, and builds the
// confirmation with the NEW buildBuyConfirmation / buildSellConfirmation
// from the shipped frontend code. The confirmation must state the write
// plus the current balance — never a balance delta as this tx's fill.
// Also prints the finalized transaction object's keys as evidence that
// no return-value / output / logs field exists on it.
// Usage: node scripts/trade_fill_live_check.mjs
import { build } from '/home/hatch/workspace/jokes-launchpad/frontend/node_modules/esbuild/lib/main.js'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'

const OUT = '/tmp/trade-fill-live.bundle.mjs'
await build({
  entryPoints: ['/home/hatch/workspace/jokes-launchpad/frontend/src/lib/genlayer.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: OUT,
  logLevel: 'silent',
  define: {
    'import.meta.env.VITE_CHAIN_ID': '"61999"',
    'import.meta.env.VITE_CONTRACT_ADDRESS':
      '"0x78D8245F7Ae6449717533BA974a1b50BCcB370B8"',
  },
})
const lib = await import(pathToFileURL(OUT).href)

const ROOT = '/home/hatch/workspace/jokes-launchpad'
const BURNER = '0x9480bb0Dc7aAe5b13B239132105083481eE94f8C'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function call(...args) {
  return execFileSync('node', ['scripts/call.mjs', ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 120000,
  }).trim()
}

async function writeAndWait(method, argsJson, valueWei) {
  const hash = call('write', method, argsJson, ...(valueWei ? [valueWei] : []))
    .split('\n')
    .filter(Boolean)
    .pop()
  console.log(`tx submitted: ${method} ${argsJson} -> ${hash}`)
  for (let i = 0; i < 40; i++) {
    await sleep(15000)
    try {
      const raw = call('tx', hash)
      const tx = JSON.parse(raw)
      const status = tx.statusName ?? tx.status
      const exec = tx.txExecutionResultName ?? tx.txExecutionResult
      console.log(`  poll ${i + 1}: status=${status} exec=${exec}`)
      if (status === 'FINALIZED' && exec === 'FINISHED_WITH_RETURN') {
        console.log(`  finalized. tx object keys: ${Object.keys(tx).sort().join(', ')}`)
        // No field on the finalized tx carries the contract method's
        // return value (the minted token count / the GEN refund).
        // `eq_blocks_outputs` is present, but it is RLP-encoded
        // consensus equivalence data (sender address + "finalized"),
        // not the method's return: it contains no token amount.
        // `tx_data` is the input calldata, not the output.
        const leak = Object.keys(tx).filter((k) => /return/i.test(k))
        console.log(`  return-value fields on the finalized tx: ${leak.length ? leak.join(', ') : '(none)'}`)
        console.log(`  eq_blocks_outputs present (consensus equivalence data, not the method return): ${'eq_blocks_outputs' in tx}`)
        return { hash, tx }
      }
      if (exec === 'FINISHED_WITH_ERROR' || status === 'UNDETERMINED') {
        throw new Error(`tx did not succeed: status=${status} exec=${exec}`)
      }
    } catch (e) {
      if (/did not succeed/.test(e.message)) throw e
      console.log(`  poll ${i + 1}: tx not readable yet (${String(e.message).slice(0, 80)})`)
    }
  }
  throw new Error('timed out waiting for finalization')
}

function balance() {
  const out = call('read', 'get_balance', JSON.stringify([{ $addr: BURNER }, 0]))
  return BigInt(out.trim())
}

console.log(`burner $V5OJEK balance before: ${balance()}`)

// --- live buy: 0.01 GEN ----------------------------------------------------
const buy = await writeAndWait('buy', '[0]', '10000000000000000')
const balAfterBuy = balance()
console.log(`burner $V5OJEK balance after buy: ${balAfterBuy}`)
const buyDetail = lib.buildBuyConfirmation(10n ** 16n, balAfterBuy, 'V5OJEK')
console.log(`BUY CONFIRMATION: ${buyDetail}`)
if (/Bought [\d,]+/.test(buyDetail)) throw new Error('buy confirmation still attributes a fill')

// --- live sell: 100 tokens -------------------------------------------------
const sell = await writeAndWait('sell', '[0, 100]')
const balAfterSell = balance()
console.log(`burner $V5OJEK balance after sell: ${balAfterSell}`)
const sellDetail = lib.buildSellConfirmation(100n, balAfterSell, 'V5OJEK')
console.log(`SELL CONFIRMATION: ${sellDetail}`)
if (/GEN/.test(sellDetail)) throw new Error('sell confirmation still shows a GEN figure')

console.log(`\nLIVE CHECK PASS.\n  buy tx:  ${buy.hash}\n  sell tx: ${sell.hash}`)
