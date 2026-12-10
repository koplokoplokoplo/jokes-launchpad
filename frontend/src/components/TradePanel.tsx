import { useEffect, useState } from 'react'
import {
  buyTokens,
  fetchBalance,
  fetchGenBalance,
  fetchToken,
  formatGen,
  formatTokens,
  humanizeError,
  parseGen,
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

/**
 * Buy/sell panel for one launched token. Quote preview comes from the live
 * curve price (estimate — the contract credits the exact amount, read back
 * after confirmation). Amounts are exact: GenLayer writes carry the amount,
 * there is no slippage setting to misconfigure.
 */
export default function TradePanel({
  wallet,
  joke,
  onTraded,
}: {
  wallet: WalletState | null
  joke: Joke | null
  onTraded: () => void
}) {
  const [side, setSide] = useState<'buy' | 'sell'>('buy')
  const [amount, setAmount] = useState('0.1')
  const [token, setToken] = useState<TokenInfo | null>(null)
  const [myBalance, setMyBalance] = useState<bigint | null>(null)
  const [genBalance, setGenBalance] = useState<bigint | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<TxProgress | null>(null)
  const [error, setError] = useState('')
  const [errorDetail, setErrorDetail] = useState('')

  useEffect(() => {
    if (!joke) return
    let cancelled = false
    setLoading(true)
    const load = async () => {
      try {
        const t = await fetchToken(joke.id)
        if (!cancelled) setToken(t)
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

  if (!joke) {
    return (
      <section id="trade" className="panel trade-panel">
        <h2>Trade</h2>
        <p className="muted">
          Pick a launched token on the board above and trade it here. Buy with
          GEN, sell back to GEN — the price moves along the bonding curve with
          every trade.
        </p>
      </section>
    )
  }

  const price = token?.price ?? joke.price
  let quote: bigint | null = null
  let quoteLabel = ''
  let amountValid = false
  try {
    if (side === 'buy') {
      const genWei = parseGen(amount)
      amountValid = genWei > 0n
      quote = price > 0n ? quoteBuy(genWei, price) : null
      quoteLabel = 'You receive (est.)'
    } else {
      const tokenWei = parseGen(amount)
      amountValid = tokenWei > 0n && (myBalance === null || tokenWei <= myBalance)
      quote = price > 0n ? quoteSell(tokenWei, price) : null
      quoteLabel = 'You receive (est.)'
    }
  } catch {
    amountValid = false
  }

  const trade = async () => {
    if (!wallet || !amountValid || busy) return
    setBusy(true)
    setError('')
    setErrorDetail('')
    setProgress(null)
    try {
      if (side === 'buy') {
        await buyTokens(wallet, joke.id, parseGen(amount), setProgress)
      } else {
        await sellTokens(wallet, joke.id, parseGen(amount), setProgress)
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
    setAmount(formatTokens(v))
  }

  return (
    <section id="trade" className="panel trade-panel">
      <h2>
        Trade ${joke.symbol || joke.name} {joke.launched ? '' : '(not launched yet)'}
      </h2>
      <p className="joke-text small-quote">“{joke.text}”</p>
      <div className="trade-stats">
        <span>
          Price: <strong>{price > 0n ? `${formatGen(price)} GEN` : '—'}</strong>
        </span>
        <span>
          Supply: <strong>{token ? formatTokens(token.supply) : '—'}</strong>
        </span>
        <span>
          Reserve: <strong>{token ? `${formatGen(token.reserve)} GEN` : '—'}</strong>
        </span>
        <span>
          Your balance:{' '}
          <strong>
            {myBalance === null ? (wallet ? '…' : 'connect wallet') : `${formatTokens(myBalance)} $${joke.symbol}`}
          </strong>
        </span>
        <span>
          Your GEN: <strong>{genBalance === null ? '—' : `${formatGen(genBalance)} GEN`}</strong>
        </span>
      </div>
      {loading && <p className="muted small">Loading live curve data…</p>}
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
          placeholder="0.1"
          disabled={busy}
        />
      </label>
      <div className="chips">
        {side === 'buy'
          ? BUY_CHIPS.map((c) => (
              <button key={c} className="chip" onClick={() => setAmount(c)} disabled={busy}>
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
        <span>{quoteLabel}</span>
        <strong>
          {quote === null
            ? price > 0n
              ? 'Enter an amount'
              : 'Price not available yet'
            : side === 'buy'
              ? `${formatTokens(quote)} $${joke.symbol}`
              : `${formatGen(quote)} GEN`}
        </strong>
        <span className="muted small">
          Estimate from the current curve price — the contract credits the
          exact amount. No slippage setting: writes carry exact amounts.
        </span>
      </div>
      {!wallet && <p className="warn">Connect your wallet to trade.</p>}
      <button
        className="btn btn-primary btn-lg"
        onClick={() => void trade()}
        disabled={!wallet || !amountValid || busy || !joke.launched}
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
    </section>
  )
}
