import { useCallback, useEffect, useState } from 'react'
import {
  fetchBalance,
  fetchJoke,
  fetchJokeCount,
  fetchToken,
  failedRules,
  formatGen,
  formatTokenCount,
  getMyTxs,
  humanizeError,
  isSubmitter,
  launchToken,
  priceAt,
  recordMyTx,
  type Joke,
  type TokenInfo,
  type TxProgress,
} from '../lib/genlayer'
import { explorerAddress, explorerTx } from '../lib/config'
import type { WalletState } from './WalletBar'
import { VerdictBadge } from './SubmitJoke'
import TradePanel from './TradePanel'
import TxStatus from './TxStatus'
import { navigate } from '../lib/router'

/**
 * Token/joke detail page — /joke/:id.
 *
 * Shows ONLY what is actually available:
 *   on-chain (get_joke / get_token): joke text, scores + judge reason,
 *   verdict, token name/symbol, submitter address, supply, price,
 *   reserve, launch status. Market cap is supply × current price.
 *   local only: your transactions from this browser (localStorage),
 *   your balance.
 * Honestly unavailable (and labelled as such in the UI): submission
 * dates (the contract stores no timestamps), full trade history and
 * holder lists (no on-chain event indexer exists), and any price
 * history — the chart below is the BONDING CURVE (price at each
 * supply level, from the verified formula), not a price history.
 */
export default function JokeDetail({
  id,
  wallet,
  onSelectJoke,
  onTraded,
}: {
  id: number
  wallet: WalletState | null
  onSelectJoke: (j: Joke) => void
  onTraded: () => void
}) {
  const [joke, setJoke] = useState<Joke | null>(null)
  const [token, setToken] = useState<TokenInfo | null>(null)
  const [myBalance, setMyBalance] = useState<bigint | null>(null)
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)
  const [error, setError] = useState('')
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null)
  const [launching, setLaunching] = useState(false)
  const [progress, setProgress] = useState<TxProgress | null>(null)
  const [txError, setTxError] = useState('')
  const [txErrorDetail, setTxErrorDetail] = useState('')

  const load = useCallback(async () => {
    // A non-numeric or negative id (/joke/abc, /joke/-1) is not a joke
    // at all — say so directly instead of attempting a contract read.
    if (!Number.isInteger(id) || id < 0) {
      setNotFound(true)
      setLoading(false)
      return
    }
    setLoading(true)
    setError('')
    setNotFound(false)
    // A read can fail transiently (the Studio RPC drops a call now and
    // then — the board hit the same thing) — retry twice with a short
    // pause before telling the user it failed. A definitive "no such
    // joke" never retries.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        // Check the count FIRST: an id past the end (/joke/999) is a
        // certain "not found" however the SDK phrases a revert, and a
        // read failure must never be reported as a transaction error.
        const count = await fetchJokeCount()
        if (id >= count) {
          setNotFound(true)
          setLoading(false)
          return
        }
        const [j, t] = await Promise.all([fetchJoke(id), fetchToken(id)])
        // get_joke reverts for a missing id, but a zeroed record is the
        // same signal if the read path ever returns one.
        if (!j.text && !j.name && !j.symbol) {
          setNotFound(true)
        } else {
          setJoke(j)
          setToken(t)
          setUpdatedAt(new Date())
          if (wallet) {
            setMyBalance(await fetchBalance(wallet.address, id).catch(() => null))
          }
        }
        setLoading(false)
        return
      } catch (e) {
        if (attempt === 2) {
          const msg = e instanceof Error ? e.message : String(e)
          if (/no such joke|not found|revert/i.test(msg)) {
            setNotFound(true)
          } else {
            // A read is not a transaction — never show the tx-failure text
            // (or its "Details" control, which does not exist here).
            setError(
              /failed to fetch|network|timeout|timed out/i.test(msg)
                ? 'Could not reach the Studionet RPC — the joke did not load. Check your connection and try again.'
                : 'Could not load this joke from the contract. Try refreshing the page.',
            )
          }
          setLoading(false)
        } else {
          await new Promise((r) => window.setTimeout(r, 1000))
        }
      }
    }
  }, [id, wallet])

  useEffect(() => {
    void load()
  }, [load])

  // Per-joke tab title (App sets the per-page default; this refines it
  // once the joke is known, and names the not-found case honestly).
  useEffect(() => {
    document.title = joke
      ? `$${joke.symbol || joke.name} · Joke #${joke.id} — Jokes Launchpad`
      : notFound
        ? 'Joke not found — Jokes Launchpad'
        : `Joke #${id} — Jokes Launchpad`
  }, [joke, notFound, id])

  const launch = async () => {
    // Contract-side, only the submitter can launch (v5); the button
    // below is hidden for everyone else, this is a belt-and-braces
    // guard so a stale render can never send the doomed tx.
    if (!wallet || !joke || launching || !isSubmitter(wallet.address, joke)) return
    setLaunching(true)
    setTxError('')
    setTxErrorDetail('')
    try {
      const { hash } = await launchToken(wallet, joke.id, setProgress)
      recordMyTx({
        jokeId: joke.id,
        kind: 'launch',
        hash,
        at: Date.now(),
        detail: `Launched $${joke.symbol} — token is now tradable`,
      })
      await load()
      onTraded()
    } catch (e) {
      setTxError(humanizeError(e))
      setTxErrorDetail(e instanceof Error ? e.message : String(e))
      setProgress(null)
    } finally {
      setLaunching(false)
    }
  }

  const backToBoard = (e: React.MouseEvent) => {
    // /#board is shareable and lands at the board; if we arrived from
    // the board, JokeBoard restores filter/sort/scroll instead.
    e.preventDefault()
    navigate('/#board')
  }

  if (loading) {
    return (
      <main>
        <section className="panel detail-panel">
          <p className="muted">Loading joke #{id} from the contract…</p>
          <div className="detail-skeleton" aria-hidden="true">
            <div className="skeleton-line skeleton-line--wide" />
            <div className="skeleton-line" />
            <div className="skeleton-line skeleton-line--short" />
          </div>
        </section>
      </main>
    )
  }

  if (notFound || !joke) {
    return (
      <main>
        <section className="panel detail-panel not-found">
          <p className="big-emoji">😂</p>
          <h1>{error ? 'Could not load this joke.' : 'Joke not found.'}</h1>
          <p className="muted">
            {error ||
              (Number.isInteger(id)
                ? `There is no joke #${id} on the contract yet — the board only goes up to the latest submission.`
                : 'That joke number does not exist. Joke numbers are whole numbers starting at 0.')}
          </p>
          {error && (
            <button className="btn btn-primary" onClick={() => void load()}>
              Try again
            </button>
          )}{' '}
          <a className="btn btn-primary" href="/#board" onClick={backToBoard}>
            Back to the board
          </a>
        </section>
      </main>
    )
  }

  const supply = token?.supply ?? joke.supply
  const reserve = token?.reserve ?? 0n
  const price = token?.price ?? joke.price
  const marketCap = supply * price
  const approved = joke.verdict.toUpperCase() === 'APPROVED'
  const rejected = joke.verdict.toUpperCase() === 'REJECTED'
  const failed = failedRules(joke)
  const myTxs = getMyTxs(joke.id)

  return (
    <main>
      <section className="panel detail-panel">
        <a href="/#board" onClick={backToBoard} className="back-link">
          ← Back to the board
        </a>
        <div className="joke-card-top detail-head">
          <span className="joke-id">#{joke.id}</span>
          <VerdictBadge verdict={joke.verdict} />
          {joke.launched && <span className="badge badge--launched">🚀 LAUNCHED</span>}
          {approved && !joke.launched && (
            <span className="badge badge--pending">APPROVED — NOT LAUNCHED YET</span>
          )}
        </div>
        <h1 className="detail-title">“{joke.text}”</h1>
        <div className="joke-token detail-token">
          <strong>{joke.name || 'Unnamed'}</strong>
          {joke.symbol && <span className="symbol">${joke.symbol}</span>}
        </div>

        <div className="joke-scores detail-scores">
          <span className="score">
            <span className="score-label">Funny</span>
            <span className="score-value">
              {joke.funniness === null ? '–' : `${joke.funniness}/10`}
            </span>
          </span>
          <span className="score">
            <span className="score-label">Original</span>
            <span className="score-value">
              {joke.originality === null ? '–' : `${joke.originality}/10`}
            </span>
          </span>
          <span className="score">
            <span className="score-label">Appropriate</span>
            <span className="score-value">
              {joke.appropriateness === null
                ? '–'
                : joke.appropriateness
                  ? 'Yes'
                  : 'No'}
            </span>
          </span>
        </div>
        {joke.reason && (
          <blockquote className="judge-reason">Judge: “{joke.reason}”</blockquote>
        )}

        {rejected && (
          <div className="rejected-notice" role="note">
            <strong>Rejected — this joke can never launch a token.</strong>{' '}
            {failed.length > 0
              ? `It missed the bar: ${failed.join('; ')}.`
              : 'It did not pass the judge.'}{' '}
            A rejected joke stays rejected; submit a different joke instead.
          </div>
        )}

        {approved && !joke.launched && (
          <div className="launch-notice" role="note">
            <strong>Approved — but not launched yet.</strong> Approval is only
            step 2 of 3: launching is a <em>separate transaction</em> (about
            37 seconds to finalize) that only the joke&apos;s submitter can
            send — the submitter pays the small consensus fee. Until it
            lands, this token cannot be bought or sold.
            <div className="launch-notice-actions">
              {wallet && isSubmitter(wallet.address, joke) && (
                <button
                  className="btn btn-primary"
                  onClick={() => void launch()}
                  disabled={launching}
                  title="Launch this token on the bonding curve"
                >
                  {launching ? 'Launching…' : '🚀 Launch token now'}
                </button>
              )}
              {wallet && !isSubmitter(wallet.address, joke) && (
                <span className="muted small">Only the submitter can launch this token.</span>
              )}
              {!wallet && (
                <span className="muted small">Connect a wallet to launch.</span>
              )}
            </div>
            <TxStatus
              progress={progress}
              error={txError}
              errorDetail={txErrorDetail}
              onDismiss={() => {
                setProgress(null)
                setTxError('')
                setTxErrorDetail('')
              }}
            />
          </div>
        )}

        <dl className="detail-stats">
          <div>
            <dt>Price</dt>
            <dd>
              {joke.launched ? `${formatGen(price)} GEN` : '—'}
              {joke.launched && (
                <span className="muted small detail-sub">
                  per token · {price.toString()} wei
                </span>
              )}
            </dd>
          </div>
          <div>
            <dt>Supply</dt>
            <dd>
              {joke.launched ? `${formatTokenCount(supply)} $${joke.symbol}` : '—'}
            </dd>
          </div>
          <div>
            <dt>Reserve</dt>
            <dd>{joke.launched ? `${formatGen(reserve)} GEN` : '—'}</dd>
          </div>
          <div>
            <dt>Market cap</dt>
            <dd>
              {joke.launched ? `${formatGen(marketCap)} GEN` : '—'}
              {joke.launched && (
                <span className="muted small detail-sub">
                  supply × current price
                </span>
              )}
            </dd>
          </div>
          {joke.launched && (
            <div>
              <dt>Your balance</dt>
              <dd>
                {myBalance === null
                  ? wallet
                    ? '…'
                    : 'Connect wallet'
                  : `${formatTokenCount(myBalance)} $${joke.symbol}`}
              </dd>
            </div>
          )}
          <div>
            <dt>Submitted by</dt>
            <dd>
              {joke.submitter ? (
                <a
                  href={explorerAddress(joke.submitter)}
                  target="_blank"
                  rel="noreferrer"
                >
                  {joke.submitter.slice(0, 10)}…{joke.submitter.slice(-8)}
                </a>
              ) : (
                '—'
              )}
            </dd>
          </div>
        </dl>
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
        <p className="muted small">
          No submission date is shown because the contract does not store
          timestamps — only the joke, the verdict, and the submitter address.
        </p>

        {joke.launched && <CurveChart supply={supply} price={price} symbol={joke.symbol} />}
        {!joke.launched && !rejected && (
          <div className="curve-info">
            <h3>The curve it will trade on</h3>
            <p>
              Price per token at supply S:{' '}
              <code>0.000001 + 0.000000000001 × S GEN</code>. This token has
              not launched yet, so there is no supply or price — but once
              launched it trades on exactly this curve, with no fee and no
              graduation.
            </p>
          </div>
        )}

        <div className="my-txs">
          <h3>Your transactions</h3>
          {myTxs.length === 0 ? (
            <p className="muted small">
              No transactions from this browser yet. Transactions you make
              here (submit, launch, buy, sell) are saved locally and linked
              here.
            </p>
          ) : (
            <ul>
              {myTxs.map((t) => (
                <li key={t.hash}>
                  <a href={explorerTx(t.hash)} target="_blank" rel="noreferrer">
                    {t.hash.slice(0, 10)}…{t.hash.slice(-8)}
                  </a>
                  {' — '}
                  {t.detail}
                  {' · '}
                  <span className="muted">
                    {new Date(t.at).toLocaleString('en-US', {
                      month: 'short',
                      day: 'numeric',
                      year: 'numeric',
                      hour: 'numeric',
                      minute: '2-digit',
                      timeZoneName: 'short',
                    })}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className="muted small">
            Full on-chain trade history and holder lists are not shown
            because the contract keeps no event log the page can read — that
            needs an indexer, which does not exist for this contract.
            {joke.launched &&
              ' Your own balance above is read live from the contract.'}
          </p>
        </div>
      </section>

      {joke.launched && (
        <TradePanel
          wallet={wallet}
          joke={joke}
          hideDetailsLink
          onTraded={() => {
            void load()
            onTraded()
          }}
          onSelectJoke={onSelectJoke}
        />
      )}
    </main>
  )
}

/**
 * Bonding-curve chart — price at each supply level, from the verified
 * formula price(S) = 10^12 + 10^6·S wei. This is the CURVE, not a price
 * history: no trade history exists on-chain, so no historical prices
 * can be plotted. The dot marks this token's current position.
 */
function CurveChart({
  supply,
  price,
  symbol,
}: {
  supply: bigint
  price: bigint
  symbol: string
}) {
  const W = 560
  const H = 230
  const pad = { l: 64, r: 18, t: 16, b: 32 }
  const innerW = W - pad.l - pad.r
  const innerH = H - pad.t - pad.b

  const maxSupply = supply > 0n ? (supply * 3n) / 2n : 100_000n
  const p0 = priceAt(0n)
  const pMax = priceAt(maxSupply)
  const toNum = (v: bigint) => Number(v)

  const x = (s: bigint) => pad.l + (toNum(s) / toNum(maxSupply)) * innerW
  const y = (p: bigint) =>
    pad.t + innerH - ((toNum(p) - toNum(p0)) / (toNum(pMax) - toNum(p0))) * innerH

  const pts: string[] = []
  const N = 40
  for (let i = 0; i <= N; i++) {
    const s = (maxSupply * BigInt(i)) / BigInt(N)
    pts.push(`${x(s).toFixed(1)},${y(priceAt(s)).toFixed(1)}`)
  }
  const cx = x(supply)
  const cy = y(price)

  return (
    <div className="curve-chart">
      <h3>Bonding curve — price vs supply</h3>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`Bonding curve for $${symbol}: price rises linearly with supply. Current position: supply ${formatTokenCount(supply)}, price ${formatGen(price)} GEN per token.`}
      >
        <line x1={pad.l} y1={pad.t} x2={pad.l} y2={pad.t + innerH} stroke="var(--border-strong)" />
        <line x1={pad.l} y1={pad.t + innerH} x2={pad.l + innerW} y2={pad.t + innerH} stroke="var(--border-strong)" />
        <polyline
          points={pts.join(' ')}
          fill="none"
          stroke="var(--aqua)"
          strokeWidth="2.5"
          strokeLinejoin="round"
        />
        {/* current position */}
        <circle cx={cx} cy={cy} r="6" fill="var(--aqua)" stroke="var(--bg)" strokeWidth="2" />
        <text x={pad.l + 4} y={pad.t + 12} fill="var(--muted)" fontSize="11">
          {formatGen(pMax)} GEN
        </text>
        <text x={pad.l + 4} y={pad.t + innerH - 6} fill="var(--muted)" fontSize="11">
          {formatGen(p0)} GEN
        </text>
        <text x={pad.l} y={H - 8} fill="var(--muted)" fontSize="11">
          supply 0
        </text>
        <text x={pad.l + innerW} y={H - 8} fill="var(--muted)" fontSize="11" textAnchor="end">
          {formatTokenCount(maxSupply)}
        </text>
        {/* "Current supply" label (not "You are here" — most visitors
            hold nothing), two short lines so it never runs past
            the right edge: right of the dot on the left half of the
            chart, left of the dot (right-anchored) on the right half.
            The old single-line label was clipped at supply 95,445
            (the old label was cut off at high supply). */}
        {(() => {
          const rightSide = cx <= pad.l + innerW / 2
          const lx = rightSide ? cx + 10 : cx - 10
          const anchor = rightSide ? 'start' : 'end'
          // 40 px above the dot, not 24: at supply 0 the dot sits on
          // the bottom axis and the second line otherwise touches the
          // "0.000001 GEN" y-axis tick label underneath it.
          const ly = Math.max(cy - 40, pad.t + 12)
          return (
            <text x={lx} y={ly} fill="var(--text)" fontSize="12" fontWeight="700" textAnchor={anchor}>
              <tspan x={lx} dy="0">Current supply</tspan>
              <tspan x={lx} dy="14">{formatTokenCount(supply)} @ {formatGen(price)} GEN</tspan>
            </text>
          )
        })()}
      </svg>
      <p className="muted small">
        The curve itself — price at each supply level — not a price
        history. No trade history exists on-chain to plot. A buy pays
        the rising price inside the trade (the cost is the integral of
        the curve over the tokens it mints).
      </p>
    </div>
  )
}
