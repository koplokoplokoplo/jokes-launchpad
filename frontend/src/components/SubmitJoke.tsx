import { useState } from 'react'
import {
  humanizeError,
  submitJoke,
  type Joke,
  type TxProgress,
} from '../lib/genlayer'
import { CONTRACT_CONFIGURED } from '../lib/config'
import type { WalletState } from './WalletBar'
import TxStatus from './TxStatus'

function ScoreDial({ label, value }: { label: string; value: number | null }) {
  const pct = value === null ? 0 : Math.max(0, Math.min(10, value)) * 10
  return (
    <div className="dial">
      <div
        className="dial-ring"
        style={{ background: `conic-gradient(var(--lime) ${pct}%, var(--ring-track) ${pct}%)` }}
      >
        <span className="dial-value">{value === null ? '–' : value}</span>
      </div>
      <span className="dial-label">{label}</span>
    </div>
  )
}

export function VerdictBadge({ verdict }: { verdict: string }) {
  const v = verdict.toUpperCase()
  const cls =
    v === 'APPROVED' ? 'badge--approved' : v === 'REJECTED' ? 'badge--rejected' : 'badge--pending'
  return <span className={`badge ${cls}`}>{v === '' ? 'PENDING' : v}</span>
}

/**
 * Submit-a-joke form. After the tx finalizes, the LLM evaluation is read
 * back from the contract (the verdict is produced by the contract call
 * itself — nothing here is invented client-side) and shown with score
 * dials, the verdict badge, and the judge's reason quoted verbatim.
 */
export default function SubmitJoke({
  wallet,
  onSubmitted,
}: {
  wallet: WalletState | null
  onSubmitted: (joke: Joke) => void
}) {
  const [jokeText, setJokeText] = useState('')
  const [tokenName, setTokenName] = useState('')
  const [tokenSymbol, setTokenSymbol] = useState('')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<TxProgress | null>(null)
  const [error, setError] = useState('')
  const [errorDetail, setErrorDetail] = useState('')
  const [result, setResult] = useState<Joke | null>(null)
  const [lastHash, setLastHash] = useState('')

  const valid =
    jokeText.trim().length >= 10 &&
    tokenName.trim().length >= 1 &&
    /^[A-Za-z0-9]{1,10}$/.test(tokenSymbol.trim())

  const submit = async () => {
    if (!wallet || !valid || busy) return
    setBusy(true)
    setError('')
    setErrorDetail('')
    setResult(null)
    setProgress(null)
    try {
      const { hash, joke } = await submitJoke(
        wallet,
        jokeText.trim(),
        tokenName.trim(),
        tokenSymbol.trim().toUpperCase(),
        setProgress,
      )
      setLastHash(hash)
      setResult(joke)
      onSubmitted(joke)
      setJokeText('')
      setTokenName('')
      setTokenSymbol('')
    } catch (e) {
      setError(humanizeError(e))
      setErrorDetail(e instanceof Error ? e.message : String(e))
      setProgress(null)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section id="submit" className="panel submit-panel">
      <h2>Tell a joke. Get judged on-chain.</h2>
      <p className="muted">
        Submit a joke and a token name. An LLM judge running inside the
        GenLayer contract scores it for funniness, originality, and
        appropriateness — in the same transaction. Only APPROVED jokes can
        launch a token.
      </p>
      {!CONTRACT_CONFIGURED && (
        <p className="warn">
          <strong>Contract not deployed yet.</strong> The form is ready, but
          submissions are disabled until the Jokes contract address is wired
          in. Check back soon.
        </p>
      )}
      {!wallet && (
        <p className="warn">
          Connect your wallet first — submissions are signed by you, on
          Studionet.
        </p>
      )}
      <label className="field">
        <span>Your joke</span>
        <textarea
          value={jokeText}
          onChange={(e) => setJokeText(e.target.value)}
          placeholder="Why did the validator cross the road? …"
          rows={3}
          maxLength={500}
          disabled={busy}
        />
        <span className="field-hint">At least 10 characters. Keep it clean — the judge checks that too.</span>
      </label>
      <div className="field-row">
        <label className="field">
          <span>Token name</span>
          <input
            value={tokenName}
            onChange={(e) => setTokenName(e.target.value)}
            placeholder="Validator Chicken"
            maxLength={32}
            disabled={busy}
          />
        </label>
        <label className="field">
          <span>Token symbol</span>
          <input
            value={tokenSymbol}
            onChange={(e) => setTokenSymbol(e.target.value.toUpperCase())}
            placeholder="CHKN"
            maxLength={10}
            disabled={busy}
          />
          <span className="field-hint">Letters/numbers, max 10.</span>
        </label>
      </div>
      <button
        className="btn btn-primary btn-lg"
        onClick={() => void submit()}
        disabled={!wallet || !valid || busy || !CONTRACT_CONFIGURED}
      >
        {busy ? 'Submitting — waiting for the judge…' : 'Submit joke for judging'}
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
      {result && (
        <div className="verdict-card" aria-live="polite">
          <div className="verdict-head">
            <h3>
              {result.name} <span className="symbol">${result.symbol}</span>
            </h3>
            <VerdictBadge verdict={result.verdict} />
          </div>
          <div className="dials">
            <ScoreDial label="Funniness" value={result.funniness} />
            <ScoreDial label="Originality" value={result.originality} />
            <div className="dial">
              <div className="dial-ring dial-ring--bool">
                <span className="dial-value">
                  {result.appropriateness === null
                    ? '–'
                    : result.appropriateness
                      ? '✓'
                      : '✗'}
                </span>
              </div>
              <span className="dial-label">Appropriate</span>
            </div>
          </div>
          {result.reason && (
            <blockquote className="judge-reason">“{result.reason}”</blockquote>
          )}
          <p className="muted">
            {result.verdict.toUpperCase() === 'APPROVED'
              ? 'Approved — this joke can launch its token from the board below.'
              : result.verdict.toUpperCase() === 'REJECTED'
                ? 'Rejected — the judge said no. Try a funnier one.'
                : 'Verdict pending — refresh the board in a moment.'}
          </p>
          {lastHash && (
            <p className="muted small">Submission tx: {lastHash.slice(0, 12)}…</p>
          )}
        </div>
      )}
    </section>
  )
}
