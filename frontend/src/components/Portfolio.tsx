import { useEffect, useState } from 'react'
import {
  fetchBalance,
  fetchJokes,
  formatGen,
  formatTokenCount,
  isSubmitter,
  quoteSell,
  type Joke,
} from '../lib/genlayer'
import type { WalletState } from './WalletBar'
import { navigate } from '../lib/router'

/**
 * Portfolio: every launched token the connected wallet holds, in one
 * list — balance, what the whole position is worth if sold now, and
 * share of supply. Clicking a row opens the Trade page with that token
 * armed.
 * Without a wallet it says so plainly instead of showing an empty list.
 */
export default function Portfolio({
  wallet,
  refreshKey,
  onSelectJoke,
}: {
  wallet: WalletState | null
  refreshKey: number
  onSelectJoke: (j: Joke) => void
}) {
  const [rows, setRows] = useState<{ joke: Joke; balance: bigint }[]>([])
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (!wallet) {
      setRows([])
      return
    }
    let cancelled = false
    setLoading(true)
    void (async () => {
      try {
        const launched = (await fetchJokes()).filter((j) => j.launched)
        const balances = await Promise.all(
          launched.map((j) =>
            fetchBalance(wallet.address, j.id).catch(() => 0n),
          ),
        )
        if (cancelled) return
        setRows(
          launched
            .map((j, i) => ({ joke: j, balance: balances[i] }))
            .filter((r) => r.balance > 0n),
        )
      } catch {
        /* a failed read leaves the previous rows in place */
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [wallet, refreshKey])

  const pick = (j: Joke) => {
    onSelectJoke(j)
    navigate('/trade')
  }

  return (
    <section className="panel portfolio-panel">
      <h2>Your portfolio</h2>
      {!wallet ? (
        <>
          <p className="muted">
            Connect your wallet to see the tokens you hold.
          </p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              window.scrollTo({ top: 0, behavior: 'smooth' })
              window.dispatchEvent(new Event('jokes:connect-wallet'))
            }}
          >
            Connect wallet
          </button>
        </>
      ) : loading && rows.length === 0 ? (
        <p className="muted small">Loading your holdings…</p>
      ) : rows.length === 0 ? (
        <p className="muted">
          No tokens yet — buy one from the{' '}
          <a
            href="/trade"
            onClick={(e) => {
              e.preventDefault()
              navigate('/trade')
            }}
          >
            Trade page
          </a>
          .
        </p>
      ) : (
        <ul className="portfolio-list">
          {rows.map(({ joke, balance }) => {
            const sellAll = quoteSell(balance, joke.supply).refund
            const share =
              joke.supply > 0n
                ? (Number((balance * 10_000n) / joke.supply) / 100).toFixed(2)
                : '0'
            return (
              <li key={joke.id}>
                <button
                  type="button"
                  className="portfolio-row"
                  onClick={() => pick(joke)}
                >
                  <span className="portfolio-token">
                    <strong>${joke.symbol}</strong>
                    <span className="muted">{joke.name}</span>
                    {isSubmitter(wallet.address, joke) && (
                      <span className="badge badge--launched">
                        Launched by you
                      </span>
                    )}
                  </span>
                  <span className="portfolio-stats">
                    <span>
                      {formatTokenCount(balance)} ${joke.symbol}
                    </span>
                    <span className="muted">
                      worth {formatGen(sellAll)} GEN if sold all · {share}% of
                      supply
                    </span>
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
