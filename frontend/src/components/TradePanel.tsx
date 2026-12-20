import { useEffect, useRef, useState } from 'react'
import {
  buildBuyConfirmation,
  buildSellConfirmation,
  buyTokens,
  fetchBalance,
  fetchGenBalance,
  fetchJokes,
  fetchToken,
  formatGen,
  formatGenShort,
  formatTokenCount,
  humanizeError,
  parseGen,
  parseTokenCount,
  quoteBuy,
  quoteSell,
  recordMyTx,
  releaseTradeLock,
  sellTokens,
  tradeLockKey,
  tryAcquireTradeLock,
  waitForTradeLock,
  type Joke,
  type TokenInfo,
  type TxProgress,
} from '../lib/genlayer'
import { navigate } from '../lib/router'
import type { WalletState } from './WalletBar'
import TokenCombobox from './TokenCombobox'
import TxStatus from './TxStatus'

const BUY_CHIPS = ['0.01', '0.1', '1']
const SELL_PCTS = [25, 50, 75, 100]
const SELECTED_TOKEN_KEY = 'jokes-launchpad:selected-token'
/** A buy above this size is almost certainly a typo — warn, don't block. */
const LARGE_BUY_WARN_WEI = 10n * 10n ** 18n

/**
 * Buy/sell panel for one launched token.
 *
 * Quotes use the CONTRACT's exact math (v2, integrated curve — see
 * lib/genlayer.ts):
 *   buy:  the contract mints the largest n whose integral cost
 *         n*P0 + K*(n*S + n*(n-1)/2) fits the GEN sent, and refunds
 *         the dust immediately. A big buy pays the rising price inside
 *         the trade, so 0.1 GEN at supply 0 buys 95,445 tokens.
 *   sell: refund is the integral over [S-n, S) — every partial sell
 *         is fully payable; selling the entire supply returns the
 *         whole reserve (your whole balance only if sole holder).
 * The panel never shows an estimate the contract cannot actually pay:
 * sells are validated against total supply, your balance, and the
 * reserve before any number is shown.
 *
 * Buy and Sell keep SEPARATE amounts — 1 GEN to spend is not 1 token
 * to sell — each preserved when flipping tabs, both reset to sensible
 * defaults (0.1 GEN / 10 tokens) when the selected token changes, so a
 * huge amount never carries over onto a different token. The Sell
 * amount is really prefilled (not just a placeholder), so the estimate
 * always matches what is in the field.
 *
 * Curve data is cached per token (module-level, below): switching back
 * to a token shows its last known curve immediately while a fresh read
 * revalidates in the background. The trade button stays disabled until
 * the fresh read lands, so a cached quote is never traded on as final.
 */
const curveCache = new Map<number, { token: TokenInfo; launched: Joke[] }>()
export default function TradePanel({
  wallet,
  joke,
  onTraded,
  onSelectJoke,
  hideDetailsLink = false,
}: {
  wallet: WalletState | null
  joke: Joke | null
  onTraded: () => void
  onSelectJoke: (j: Joke) => void
  /** True inside the token's own detail page, where the
   *  "View $TOKEN details" link would point at the page itself. */
  hideDetailsLink?: boolean
}) {
  const [side, setSide] = useState<'buy' | 'sell'>('buy')
  const [buyAmount, setBuyAmount] = useState('0.1')
  const [sellAmount, setSellAmount] = useState('10')
  const [token, setToken] = useState<TokenInfo | null>(null)
  const [launched, setLaunched] = useState<Joke[]>([])
  const [myBalance, setMyBalance] = useState<bigint | null>(null)
  const [genBalance, setGenBalance] = useState<bigint | null>(null)
  const [loading, setLoading] = useState(false)
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<TxProgress | null>(null)
  const [error, setError] = useState('')
  const [errorDetail, setErrorDetail] = useState('')
  // Trade confirmation, e.g. "Buy confirmed — you sent 0.01 GEN. Your
  // current balance is 9,950 $GASLIT." — write confirmed plus a fresh
  // current-balance snapshot, never a balance delta as this tx's fill.
  const [tradeDetail, setTradeDetail] = useState('')
  const restoredRef = useRef(false)
  // Launched-token list for the picker when nothing is selected yet:
  // loading / error state so /trade never looks silently empty.
  const [listLoading, setListLoading] = useState(false)
  const [listError, setListError] = useState('')
  const [listReload, setListReload] = useState(0)

  // Load the token's live curve data. When the selected token changes,
  // the OLD token's numbers are cleared immediately and both amounts
  // reset — the panel never shows $ALONE's reserve under $SARCASM's name.
  useEffect(() => {
    if (!joke) return
    let cancelled = false
    const cached = curveCache.get(joke.id)
    setToken(cached?.token ?? null)
    if (cached) setLaunched(cached.launched)
    setMyBalance(null)
    setGenBalance(null)
    setBuyAmount('0.1')
    setSellAmount('10')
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
        curveCache.set(joke.id, { token: t, launched: list })
        setToken(t)
        setLaunched(list)
        setUpdatedAt(new Date())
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
    // Same 30 s cadence as the board: the two panels read on different
    // cycles by design, and each now stamps its own "last updated" so
    // a transient mismatch reads as what it is — two reads taken at
    // different seconds — instead of contradictory numbers.
    const t = window.setInterval(() => void load(), 30_000)
    return () => {
      cancelled = true
      window.clearInterval(t)
    }
  }, [joke, wallet])

  // No token selected (e.g. reloaded on /trade): restore the last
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
    setListLoading(true)
    setListError('')
    void fetchJokes()
      .then((js) => {
        if (!cancelled) setLaunched(js.filter((j) => j.launched))
      })
      .catch(() => {
        if (!cancelled) setListError('Could not load the launched tokens.')
      })
      .finally(() => {
        if (!cancelled) setListLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [joke, listReload])

  if (!joke) {
    return (
      <section id="trade" className="panel trade-panel">
        <h2>Trade</h2>
        <p className="muted">
          Pick a launched token and trade it here. Buy with GEN, sell back
          to GEN — the price moves along the bonding curve with every trade.
        </p>
        {listLoading && <p className="muted">Loading launched tokens…</p>}
        {listError && (
          <p className="field-error">
            {listError}{' '}
            <button className="btn btn-ghost btn-sm" onClick={() => setListReload((n) => n + 1)}>
              Retry
            </button>
          </p>
        )}
        {launched.length > 0 && (
          <label className="field">
            <span>Token</span>
            <TokenCombobox
              tokens={launched}
              selectedId={null}
              onSelect={onSelectJoke}
              placeholder={`Search ${launched.length} launched token${launched.length === 1 ? '' : 's'}…`}
            />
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
          impactLine = `Price ${formatGen(q.priceBefore)} → ${formatGen(q.priceAfter)} GEN per token after this buy (+${pct.toFixed(2)}%). The price rises inside the trade — you pay the integral of the curve, not the pre-trade price for all ${formatTokenCount(q.tokens)} tokens.${q.dust > 0n ? ` ${formatGen(q.dust)} GEN dust is refunded immediately.` : ''}`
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
            impactLine = `Price ${formatGen(q.priceBefore)} → ${formatGen(q.priceAfter)} GEN per token after this sell (−${pct.toFixed(2)}%). The refund is the integral of the price over the tokens you burn, so any partial sell is fully payable. Selling your whole balance returns the whole reserve only if you are the sole holder.`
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
    setTradeDetail('')
    // Cross-tab trade lock (secondary hardening only): another tab of
    // this wallet trading the same token waits, so its read-back cannot
    // land between our submit and settle. The confirmation below stays
    // correct even without the lock — it never reports a balance delta
    // as this transaction's fill (see buildBuyConfirmation /
    // buildSellConfirmation), because a delta would count a concurrent
    // trade from another tab or device as our own fill.
    const lockKey = tradeLockKey(wallet.address, joke.id)
    let lockToken = tryAcquireTradeLock(lockKey)
    if (lockToken === null) {
      await waitForTradeLock(lockKey, setProgress)
      lockToken = tryAcquireTradeLock(lockKey)
    }
    // The confirmation is built from transaction-specific facts only:
    // GEN sent (buy) or tokens burned (sell), plus a fresh
    // current-balance snapshot. Never a balance delta.
    let detail = ''
    try {
      if (side === 'buy') {
        const genWei = parseGen(buyAmount)
        const { hash, balance } = await buyTokens(wallet, joke.id, genWei, setProgress)
        detail = buildBuyConfirmation(genWei, balance, joke.symbol)
        recordMyTx({
          jokeId: joke.id,
          kind: 'buy',
          hash,
          at: Date.now(),
          detail,
        })
      } else {
        // Tokens are plain integer counts — never 18-decimal scaled.
        const tokens = parseTokenCount(sellAmount) ?? 0n
        const { hash, balance } = await sellTokens(wallet, joke.id, tokens, setProgress)
        detail = buildSellConfirmation(tokens, balance, joke.symbol)
        recordMyTx({
          jokeId: joke.id,
          kind: 'sell',
          hash,
          at: Date.now(),
          detail,
        })
      }
      const [b, g, t] = await Promise.all([
        fetchBalance(wallet.address, joke.id),
        fetchGenBalance(wallet.address),
        fetchToken(joke.id),
      ])
      setMyBalance(b)
      setGenBalance(g)
      setToken(t)
      curveCache.set(joke.id, { token: t, launched })
      setTradeDetail(detail)
      window.dispatchEvent(new Event('jokes:refresh-balances'))
      onTraded()
    } catch (e) {
      setError(humanizeError(e))
      setErrorDetail(e instanceof Error ? e.message : String(e))
      setProgress(null)
    } finally {
      if (lockToken !== null) releaseTradeLock(lockKey, lockToken)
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
        <TokenCombobox
          tokens={launched.length > 0 ? launched : [joke]}
          selectedId={joke.id}
          onSelect={onSelectJoke}
          disabled={busy}
        />
      </label>
      {!hideDetailsLink && (
        <p className="muted small">
          <a
            href={`/joke/${joke.id}`}
            onClick={(e) => {
              e.preventDefault()
              navigate(`/joke/${joke.id}`)
            }}
          >
            View ${joke.symbol} details →
          </a>
          {' · '}scores, judge&apos;s reason, curve chart, market cap, your
          transactions.
        </p>
      )}
      {!token ? (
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
          <span className="trade-balance">
            Your balance:{' '}
            <strong>
              {myBalance === null
                ? wallet
                  ? '…'
                  : 'connect wallet'
                : `${formatTokenCount(myBalance)} $${joke.symbol}`}
            </strong>
            {myBalance !== null && myBalance > 0n && (
              <span className="muted small">
                {' '}
                · worth {formatGen(quoteSell(myBalance, supply).refund)} GEN if
                sold all
                {supply > 0n
                  ? ` (${(Number((myBalance * 10_000n) / supply) / 100).toFixed(2)}% of supply)`
                  : ''}
              </span>
            )}
          </span>
          <span>
            Your GEN:{' '}
            <strong title={genBalance === null ? undefined : `${formatGen(genBalance)} GEN`}>
              {genBalance === null ? '—' : `${formatGenShort(genBalance)} GEN`}
            </strong>
          </span>
        </div>
      )}
      {loading && token && (
        <p className="muted small">Updating curve data…</p>
      )}
      {updatedAt && (
        <p className="muted small">
          Live from the contract · last updated{' '}
          {updatedAt.toLocaleString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
            second: '2-digit',
            timeZoneName: 'short',
          })}
        </p>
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
          // No silent sanitizing: the raw text goes to the validators
          // below, so "-5" or "abc" produce an error message instead of
          // quietly becoming "5" or an empty field.
          onChange={(e) => setAmount(e.target.value)}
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
              <button
                key={c}
                className={buyAmount === c ? 'chip chip--on' : 'chip'}
                onClick={() => setBuyAmount(c)}
                disabled={busy}
                aria-pressed={buyAmount === c}
              >
                {c} GEN
              </button>
            ))
          : SELL_PCTS.map((p) => (
              <button
                key={p}
                className={
                  myBalance !== null &&
                  sellAmount === ((myBalance * BigInt(p)) / 100n).toString()
                    ? 'chip chip--on'
                    : 'chip'
                }
                onClick={() => sellPct(p)}
                disabled={busy || myBalance === null}
                title={
                  myBalance === null
                    ? 'Connect your wallet — percentage presets need your balance'
                    : p < 100
                      ? `${p}% of your balance`
                      : 'Sell your whole balance in one transaction.'
                }
              >
                {p === 100 ? '100% (sell all)' : `${p}%`}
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
          Estimate from the contract&apos;s curve math — the contract credits
          the final amount, which can differ by a few wei of integer
          rounding. No slippage setting: writes carry exact amounts.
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
        detail={tradeDetail}
        onDismiss={() => {
          setProgress(null)
          setError('')
          setErrorDetail('')
          setTradeDetail('')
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
        The price is <em>integrated</em> over every trade: a buy of G GEN
        mints the largest whole-token amount whose integral cost fits G,
        and the leftover dust is refunded immediately. A sell of T tokens
        refunds the integral over the supply range it burns.
      </p>
      <p>
        <strong>Buys move the price while they execute:</strong> a big buy
        pays the rising price inside the trade — 0.1 GEN at supply 0 buys
        95,445 tokens, not 100,000. There is no slippage setting — writes
        carry exact amounts, and the higher price applies to your tokens
        as well as to the next buyer.
      </p>
      <p>
        <strong>Partial sells never strand tokens.</strong> The reserve
        tracks the integral of the price from supply 0 to the current
        supply (within a few wei of integer rounding), so any partial
        sell is fully payable. Selling the entire supply returns the
        whole reserve; selling all of <em>your</em> tokens returns the
        whole reserve only if you are the sole holder. This fixed the v1 curve, where
        the first partial seller took more than their share: selling
        50,000 of 100,000 $GASLIT refunded 0.0525 GEN and left the other
        50,000 unsellable (tested on-chain 2026-12-11). The v1 tokens
        ($ALONE, $SARCASM, $GASLIT) stay on the old contract; this is
        the v5 contract with the integrated curve.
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
