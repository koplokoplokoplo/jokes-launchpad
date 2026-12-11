import { useEffect, useRef, useState } from 'react'
import {
  buyTokens,
  fetchBalance,
  fetchGenBalance,
  fetchJokes,
  fetchToken,
  formatGen,
  formatTokenCount,
  humanizeError,
  parseGen,
  parseTokenCount,
  quoteBuy,
  quoteSell,
  sellTokens,
  type Joke,
  type TokenInfo,
  type TxProgress,
} from '../lib/genlayer'
import type { WalletState } from './WalletBar'
import TxStatus from './TxStatus'

const BUY_CHIPS = ['0.01', '0.1', '1']
const SELL_PCTS = [25, 50, 75, 100]
const SELECTED_TOKEN_KEY = 'jokes-launchpad:selected-token'
/** A buy above this size is almost certainly a typo — warn, don't block. */
const LARGE_BUY_WARN_WEI = 10n * 10n ** 18n

/**
 * Buy/sell panel for one launched token.
 *
 * Quotes use the CONTRACT's exact math (see lib/genlayer.ts):
 *   buy:  tokens = GEN // priceAt(supply) — every token at the
 *         pre-trade marginal price; the price then moves to
 *         priceAt(supply + tokens).
 *   sell: refund = tokens * priceAt(supply - tokens) — the price is
 *         taken AFTER the burn, so a sell always pays slightly less
 *         per token than the current spot price.
 * The panel never shows an estimate the contract cannot actually pay:
 * sells are validated against total supply, your balance, and the
 * reserve before any number is shown.
 *
 * Buy and Sell keep SEPARATE amounts — 1 GEN to spend is not 1 token
 * to sell — and both amounts reset when the selected token changes, so
 * a huge amount never carries over onto a different token.
 */
export default function TradePanel({
  wallet,
  joke,
  onTraded,
  onSelectJoke,
}: {
  wallet: WalletState | null
  joke: Joke | null
  onTraded: () => void
  onSelectJoke: (j: Joke) => void
}) {
  const [side, setSide] = useState<'buy' | 'sell'>('buy')
  const [buyAmount, setBuyAmount] = useState('0.1')
  const [sellAmount, setSellAmount] = useState('')
  const [token, setToken] = useState<TokenInfo | null>(null)
  const [launched, setLaunched] = useState<Joke[]>([])
  const [myBalance, setMyBalance] = useState<bigint | null>(null)
  const [genBalance, setGenBalance] = useState<bigint | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<TxProgress | null>(null)
  const [error, setError] = useState('')
  const [errorDetail, setErrorDetail] = useState('')
  const restoredRef = useRef(false)

  // Load the token's live curve data. When the selected token changes,
  // the OLD token's numbers are cleared immediately and both amounts
  // reset — the panel never shows $ALONE's reserve under $SARCASM's name.
  useEffect(() => {
    if (!joke) return
    let cancelled = false
    setToken(null)
    setMyBalance(null)
    setGenBalance(null)
    setBuyAmount('0.1')
    setSellAmount('')
    setLoading(true)
    try {
      window.localStorage.setItem(SELECTED_TOKEN_KEY, String(joke.id))
    } catch {
      /* storage unavailable — selection just won't persist */
    }
    const load = async () => {
      try {
        const [t, list] = await Promise.all([
          fetchToken(joke.id),
          fetchJokes().then((js) => js.filter((j) => j.launched)),
        ])
        if (cancelled) return
        setToken(t)
        setLaunched(list)
        if (wallet) {
          const [b, g] = await Promise.all([
            fetchBalance(wallet.address, joke.id),
            fetchGenBalance(wallet.address),
          ])
          if (!cancelled) {
            setMyBalance(b)
            setGenBalance(g)
          }
        }
      } catch {
        /* token read failures surface via the quote area */
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void load()
    const t = window.setInterval(() => void load(), 20_000)
    return () => {
      cancelled = true
      window.clearInterval(t)
    }
  }, [joke, wallet])

  // No token selected (e.g. reloaded on /#trade): restore the last
  // traded token from localStorage once the launched list is known.
  useEffect(() => {
    if (joke || restoredRef.current || launched.length === 0) return
    restoredRef.current = true
    let stored = ''
    try {
      stored = window.localStorage.getItem(SELECTED_TOKEN_KEY) ?? ''
    } catch {
      /* ignore */
    }
    const found = launched.find((j) => String(j.id) === stored)
    if (found) onSelectJoke(found)
  }, [joke, launched, onSelectJoke])

  // Launched list for the selector when no token is selected yet.
  useEffect(() => {
    if (joke) return
    let cancelled = false
    void fetchJokes()
      .then((js) => {
        if (!cancelled) setLaunched(js.filter((j) => j.launched))
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [joke])

  if (!joke) {
    return (
      <section id="trade" className="panel trade-panel">
        <h2>Trade</h2>
        <p className="muted">
          Pick a launched token and trade it here. Buy with GEN, sell back
          to GEN — the price moves along the bonding curve with every trade.
        </p>
        {launched.length > 0 && (
          <label className="field">
            <span>Token</span>
            <select
              value=""
              onChange={(e) => {
                const found = launched.find((j) => String(j.id) === e.target.value)
                if (found) onSelectJoke(found)
              }}
            >
              <option value="" disabled>
                Pick a launched token…
              </option>
              {launched.map((j) => (
                <option key={j.id} value={j.id}>
                  ${j.symbol || j.name} — {j.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <CurveInfo />
      </section>
    )
  }

  const supply = token?.supply ?? joke.supply
  const reserve = token?.reserve ?? 0n
  const price = token?.price ?? joke.price
  const amount = side === 'buy' ? buyAmount : sellAmount
  const setAmount = side === 'buy' ? setBuyAmount : setSellAmount

  // --- Quote + validation. amountError blocks the trade; amountWarning
  // is shown but does not block. An empty amount shows the prompt. ---
  let amountError = ''
  let amountWarning = ''
  let quoteOut: string | null = null
  let impactLine = ''
  if (amount.trim() !== '' && token) {
    if (side === 'buy') {
      let genWei: bigint | null = null
      try {
        genWei = parseGen(amount)
      } catch {
        amountError = 'Invalid amount — enter a number like 0.1 (digits and one decimal point).'
      }
      if (genWei !== null) {
        if (genWei <= 0n) {
          amountError = 'Amount must be greater than 0.'
        } else if (genWei < price) {
          amountError = `Amount is below the price of one token (${formatGen(price)} GEN).`
        } else if (wallet && genBalance !== null && genWei > genBalance) {
          amountError = `Exceeds your GEN balance (${formatGen(genBalance)} GEN).`
        } else {
          const q = quoteBuy(genWei, supply)
          quoteOut = `${formatTokenCount(q.tokens)} $${joke.symbol}`
          const pct =
            q.priceBefore > 0n
              ? Number(((q.priceAfter - q.priceBefore) * 10_000n) / q.priceBefore) / 100
              : 0
          impactLine = `Price ${formatGen(q.priceBefore)} → ${formatGen(q.priceAfter)} GEN per token after this buy (+${pct.toFixed(2)}%). The contract charges the pre-trade price for all ${formatTokenCount(q.tokens)} tokens.`
          if (genWei > LARGE_BUY_WARN_WEI && !(wallet && genBalance !== null && genWei <= genBalance)) {
            amountWarning =
              'Unusually large — test wallets usually hold far less GEN. The trade will fail if your wallet does not hold this much.'
          }
        }
      }
    } else {
      let tokens: bigint | null = null
      try {
        tokens = parseTokenCount(amount)
      } catch {
        amountError = 'Invalid amount — enter a whole number of tokens (no decimals, no letters).'
      }
      if (tokens !== null) {
        if (tokens <= 0n) {
          amountError = 'Amount must be greater than 0.'
        } else if (tokens > supply) {
          amountError = `Amount exceeds the total supply (${formatTokenCount(supply)} $${joke.symbol}).`
        } else if (wallet && myBalance !== null && tokens > myBalance) {
          amountError = `You only hold ${formatTokenCount(myBalance)} $${joke.symbol}.`
        } else {
          const q = quoteSell(tokens, supply)
          if (q.refund > reserve) {
            amountError = `This refund (${formatGen(q.refund)} GEN) exceeds the reserve (${formatGen(reserve)} GEN) — the contract cannot pay it.`
          } else {
            quoteOut = `${formatGen(q.refund)} GEN`
            const pct =
              q.priceBefore > 0n
                ? Number(((q.priceBefore - q.priceAfter) * 10_000n) / q.priceBefore) / 100
                : 0
            impactLine = `Price ${formatGen(q.priceBefore)} → ${formatGen(q.priceAfter)} GEN per token after this sell (−${pct.toFixed(2)}%). The refund uses the post-burn price, so it is slightly less per token than the current spot price.`
          }
        }
      }
    }
  }

  const amountValid =
    amount.trim() !== '' && !amountError && quoteOut !== null && !loading

  const trade = async () => {
    if (!wallet || !amountValid || busy) return
    setBusy(true)
    setError('')
    setErrorDetail('')
    setProgress(null)
    try {
      if (side === 'buy') {
        await buyTokens(wallet, joke.id, parseGen(buyAmount), setProgress)
      } else {
        // Tokens are plain integer counts — never 18-decimal scaled.
        await sellTokens(wallet, joke.id, parseTokenCount(sellAmount) ?? 0n, setProgress)
      }
      const [b, g, t] = await Promise.all([
        fetchBalance(wallet.address, joke.id),
        fetchGenBalance(wallet.address),
        fetchToken(joke.id),
      ])
      setMyBalance(b)
      setGenBalance(g)
      setToken(t)
      window.dispatchEvent(new Event('jokes:refresh-balances'))
      onTraded()
    } catch (e) {
      setError(humanizeError(e))
      setErrorDetail(e instanceof Error ? e.message : String(e))
      setProgress(null)
    } finally {
      setBusy(false)
    }
  }

  const sellPct = (pct: number) => {
    if (myBalance === null) return
    const v = (myBalance * BigInt(pct)) / 100n
    setSellAmount(v.toString())
  }

  return (
    <section id="trade" className="panel trade-panel">
      <h2>
        Trade ${joke.symbol || joke.name} {joke.launched ? '' : '(not launched yet)'}
      </h2>
      <p className="joke-text small-quote">“{joke.text}”</p>
      <label className="field field--inline">
        <span>Token</span>
        <select
          value={String(joke.id)}
          onChange={(e) => {
            const found = launched.find((j) => String(j.id) === e.target.value)
            if (found) onSelectJoke(found)
          }}
          disabled={busy}
        >
          {launched.length === 0 && (
            <option value={String(joke.id)}>${joke.symbol || joke.name}</option>
          )}
          {launched.map((j) => (
            <option key={j.id} value={j.id}>
              ${j.symbol || j.name} — {j.name}
            </option>
          ))}
        </select>
      </label>
      {loading || !token ? (
        <div className="trade-skeleton" aria-label="Loading live curve data">
          <div className="skeleton-line skeleton-line--wide" />
          <div className="skeleton-line" />
          <p className="muted small">Loading live curve data for ${joke.symbol}…</p>
        </div>
      ) : (
        <div className="trade-stats">
          <span>
            Price: <strong>{price > 0n ? `${formatGen(price)} GEN` : '—'}</strong>
          </span>
          <span>
            Supply: <strong>{formatTokenCount(supply)} ${joke.symbol}</strong>
          </span>
          <span>
            Reserve: <strong>{`${formatGen(reserve)} GEN`}</strong>
          </span>
          <span>
            Your balance:{' '}
            <strong>
              {myBalance === null
                ? wallet
                  ? '…'
                  : 'connect wallet'
                : `${formatTokenCount(myBalance)} $${joke.symbol}`}
            </strong>
          </span>
          <span>
            Your GEN: <strong>{genBalance === null ? '—' : `${formatGen(genBalance)} GEN`}</strong>
          </span>
        </div>
      )}
      <div className="side-toggle" role="tablist" aria-label="Buy or sell">
        <button
          className={side === 'buy' ? 'side-toggle-btn side-toggle-btn--on' : 'side-toggle-btn'}
          onClick={() => setSide('buy')}
        >
          Buy
        </button>
        <button
          className={side === 'sell' ? 'side-toggle-btn side-toggle-btn--on' : 'side-toggle-btn'}
          onClick={() => setSide('sell')}
        >
          Sell
        </button>
      </div>
      <label className="field">
        <span>{side === 'buy' ? 'GEN to spend' : `Amount of $${joke.symbol} to sell`}</span>
        <input
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))}
          placeholder={side === 'buy' ? '0.1' : '10'}
          disabled={busy}
        />
        {amountError && <span className="field-error">{amountError}</span>}
        {side === 'sell' && !wallet && (
          <span className="field-hint">
            Connect your wallet to sell — your balance is checked on-chain, and you can never sell more than you hold.
          </span>
        )}
      </label>
      <div className="chips">
        {side === 'buy'
          ? BUY_CHIPS.map((c) => (
              <button key={c} className="chip" onClick={() => setBuyAmount(c)} disabled={busy}>
                {c} GEN
              </button>
            ))
          : SELL_PCTS.map((p) => (
              <button key={p} className="chip" onClick={() => sellPct(p)} disabled={busy || myBalance === null}>
                {p}%
              </button>
            ))}
      </div>
      <div className="quote-box">
        <span>You receive (est.)</span>
        <strong>
          {amountError
            ? '—'
            : quoteOut ?? (token ? 'Enter an amount' : 'Price not available yet')}
        </strong>
        {amountWarning && <span className="quote-warn">{amountWarning}</span>}
        {impactLine && !amountError && <span className="muted small">{impactLine}</span>}
        <span className="muted small">
          Estimate from the contract's exact curve math — the contract credits
          the exact amount. No slippage setting: writes carry exact amounts.
        </span>
      </div>
      {!wallet && <p className="warn">Connect your wallet to trade.</p>}
      <button
        className="btn btn-primary btn-lg"
        onClick={() => void trade()}
        disabled={!wallet || !amountValid || busy || !joke.launched || loading}
      >
        {busy
          ? 'Trading — waiting for validators…'
          : side === 'buy'
            ? `Buy $${joke.symbol}`
            : `Sell $${joke.symbol}`}
      </button>
      <TxStatus
        progress={progress}
        error={error}
        errorDetail={errorDetail}
        onDismiss={() => {
          setProgress(null)
          setError('')
          setErrorDetail('')
        }}
      />
      <CurveInfo />
    </section>
  )
}

/** The exact curve, in plain language — no invented fees or graduation. */
function CurveInfo() {
  return (
    <div className="curve-info">
      <h3>How the curve works</h3>
      <p>
        Price per token at supply S: <code>0.000001 + 0.000000000001 × S GEN</code>.
        A buy of G GEN gets <code>G ÷ price(supply before)</code> tokens — every
        token at the pre-trade price, so the price only moves for the <em>next</em> buyer.
        A sell of T tokens refunds <code>T × price(supply − T)</code> — the price
        after your burn, slightly less per token than the spot price.
      </p>
      <p>
        The <strong>reserve</strong> is all the GEN buyers paid in, minus all the GEN
        sellers took out. It stays in the contract and is exactly what pays the
        next seller — a sell can never pay out more than the reserve holds.
        There is <strong>no fee</strong> and <strong>no graduation</strong>: tokens trade
        on this same linear curve indefinitely.
      </p>
    </div>
  )
}
