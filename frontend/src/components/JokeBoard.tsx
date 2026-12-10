import { useCallback, useEffect, useState } from 'react'
import {
  fetchJokes,
  formatGen,
  humanizeError,
  launchToken,
  type Joke,
  type TxProgress,
} from '../lib/genlayer'
import { CONTRACT_CONFIGURED } from '../lib/config'
import type { WalletState } from './WalletBar'
import { VerdictBadge } from './SubmitJoke'
import TxStatus from './TxStatus'

export interface BoardJoke extends Joke {
  launching?: boolean
}

function Score({ label, value }: { label: string; value: number | null }) {
  return (
    <span className="score" title={`${label}: ${value ?? 'not scored yet'}`}>
      <span className="score-label">{label}</span>
      <span className="score-value">{value === null ? '–' : `${value}/10`}</span>
    </span>
  )
}

export default function JokeBoard({
  wallet,
  selectedId,
  onSelect,
  refreshKey,
  onLaunched,
}: {
  wallet: WalletState | null
  selectedId: number | null
  onSelect: (j: Joke) => void
  refreshKey: number
  onLaunched: () => void
}) {
  const [jokes, setJokes] = useState<Joke[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [launchingId, setLaunchingId] = useState<number | null>(null)
  const [progress, setProgress] = useState<TxProgress | null>(null)
  const [txError, setTxError] = useState('')
  const [txErrorDetail, setTxErrorDetail] = useState('')
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null)

  const load = useCallback(async () => {
    if (!CONTRACT_CONFIGURED) return
    setLoading(true)
    setError('')
    try {
      const list = await fetchJokes()
      setJokes(list)
      setLastRefresh(new Date())
    } catch (e) {
      setError(humanizeError(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load, refreshKey])

  useEffect(() => {
    if (!CONTRACT_CONFIGURED) return
    const t = window.setInterval(() => void load(), 30_000)
    return () => window.clearInterval(t)
  }, [load])

  const launch = async (j: Joke) => {
    if (!wallet || launchingId !== null) return
    setLaunchingId(j.id)
    setTxError('')
    setTxErrorDetail('')
    try {
      await launchToken(wallet, j.id, setProgress)
      await load()
      onLaunched()
    } catch (e) {
      setTxError(humanizeError(e))
      setTxErrorDetail(e instanceof Error ? e.message : String(e))
      setProgress(null)
    } finally {
      setLaunchingId(null)
    }
  }

  const approved = jokes.filter((j) => j.verdict.toUpperCase() === 'APPROVED').length
  const launched = jokes.filter((j) => j.launched).length

  return (
    <section id="board" className="panel board-panel">
      <div className="board-head">
        <h2>The board</h2>
        <div className="board-stats">
          <span><strong>{jokes.length}</strong> jokes</span>
          <span><strong>{approved}</strong> approved</span>
          <span><strong>{launched}</strong> launched</span>
        </div>
        <button className="btn btn-ghost btn-sm" onClick={() => void load()} disabled={loading}>
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      {lastRefresh && (
        <p className="muted small">
          Live from the contract · last refresh {lastRefresh.toLocaleTimeString()}
        </p>
      )}
      {!CONTRACT_CONFIGURED && (
        <div className="empty-state">
          <p className="big-emoji">⏳</p>
          <p>
            <strong>No contract yet.</strong> The board will fill with jokes
            the moment the Jokes contract is deployed and its address is wired
            in. Nothing here is placeholder data — every joke below will be a
            real on-chain submission with a real LLM verdict.
          </p>
        </div>
      )}
      {CONTRACT_CONFIGURED && error && <p className="field-error">{error}</p>}
      {CONTRACT_CONFIGURED && !loading && jokes.length === 0 && !error && (
        <div className="empty-state">
          <p className="big-emoji">🎤</p>
          <p>
            <strong>No jokes yet.</strong> Be the first — submit a joke above
            and let the on-chain judge decide if it deserves a token.
          </p>
        </div>
      )}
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
      <div className="joke-grid">
        {jokes.map((j) => (
          <article
            key={j.id}
            className={`joke-card ${selectedId === j.id ? 'joke-card--selected' : ''} ${j.launched ? 'joke-card--launched' : ''}`}
          >
            <div className="joke-card-top">
              <span className="joke-id">#{j.id}</span>
              <VerdictBadge verdict={j.verdict} />
              {j.launched && <span className="badge badge--launched">🚀 LAUNCHED</span>}
            </div>
            <p className="joke-text">“{j.text}”</p>
            <div className="joke-token">
              <strong>{j.name || 'Unnamed'}</strong>
              {j.symbol && <span className="symbol">${j.symbol}</span>}
            </div>
            <div className="joke-scores">
              <Score label="Funny" value={j.funniness} />
              <Score label="Original" value={j.originality} />
              <span className="score">
                <span className="score-label">Appropriate</span>
                <span className="score-value">
                  {j.appropriateness === null ? '–' : j.appropriateness ? 'Yes' : 'No'}
                </span>
              </span>
            </div>
            {j.reason && <p className="joke-reason">Judge: “{j.reason}”</p>}
            <div className="joke-market">
              <span>
                Price: <strong>{j.price > 0n ? `${formatGen(j.price)} GEN` : '—'}</strong>
              </span>
              <span>
                Supply: <strong>{j.supply > 0n ? formatGen(j.supply) : '—'}</strong>
              </span>
            </div>
            <div className="joke-actions">
              {j.verdict.toUpperCase() === 'APPROVED' && !j.launched && (
                <button
                  className="btn btn-primary btn-sm"
                  onClick={() => void launch(j)}
                  disabled={!wallet || launchingId !== null || !CONTRACT_CONFIGURED}
                  title={!wallet ? 'Connect your wallet to launch' : 'Launch this token on the bonding curve'}
                >
                  {launchingId === j.id ? 'Launching…' : '🚀 Launch token'}
                </button>
              )}
              {j.launched && (
                <button className="btn btn-primary btn-sm" onClick={() => onSelect(j)}>
                  Trade ${j.symbol || j.name}
                </button>
              )}
              {j.verdict.toUpperCase() === 'APPROVED' && !j.launched && !wallet && (
                <span className="muted small">Connect a wallet to launch.</span>
              )}
            </div>
          </article>
        ))}
      </div>
    </section>
  )
}
