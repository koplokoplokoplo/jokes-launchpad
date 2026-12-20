import { useEffect, useRef, useState } from 'react'
import {
  duplicateJokeIdFromError,
  fetchJokes,
  failedRules,
  findMySubmittedJoke,
  humanizeError,
  isConsensusFailure,
  isDuplicateSubmission,
  isReadbackTimeout,
  isSubmitter,
  launchToken,
  recordMyTx,
  stripPythonWhitespace,
  submitJoke,
  txHashFromError,
  type Joke,
  type TxProgress,
} from '../lib/genlayer'
import { explorerTx } from '../lib/config'
import { navigate } from '../lib/router'
import type { WalletState } from './WalletBar'
import TxStatus from './TxStatus'

function ScoreDial({ label, value }: { label: string; value: number | null }) {
  const pct = value === null ? 0 : Math.max(0, Math.min(10, value)) * 10
  return (
    <div className="dial">
      <div
        className="dial-ring"
        style={{ background: `conic-gradient(var(--aqua) ${pct}%, var(--ring-track) ${pct}%)` }}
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

// Contract limits (contracts/jokes_launchpad_v5.py — submit_joke):
// joke 1–2000 chars, token name 1–64, token symbol 1–12. The form
// enforces exactly these — nothing is truncated silently.
const JOKE_MIN = 10
const JOKE_MAX = 2000
const NAME_MAX = 64
const SYMBOL_MAX = 12
const SYMBOL_RE = /^[A-Za-z0-9]+$/
const DRAFT_KEY = 'jokes-launchpad:submit-draft'
// A consensus-failed submit is persisted so the notice is still there
// if the user navigates away and comes back to /submit. It is tied to
// the draft it belongs to and cleared on dismiss or on a successful
// submit, so a stale notice can never outlive its draft.
const CONSENSUS_FAILED_KEY = 'jokes-launchpad:consensus-failed'

type ConsensusFailed = { hash: string; joke: string; name: string; symbol: string; at: number }

// A submit that finalized but whose record could not be confirmed on
// the board after polling. Deliberately NOT persisted to localStorage
// (unlike a consensus failure): the joke may already be saved, so a
// stale notice outliving the draft would be wrong.
type ReadbackTimeout = { hash: string; joke: string; name: string; symbol: string; at: number }

function loadConsensusFailed(): ConsensusFailed | null {
  try {
    const raw = window.localStorage.getItem(CONSENSUS_FAILED_KEY)
    if (!raw) return null
    const d = JSON.parse(raw) as Partial<ConsensusFailed>
    if (typeof d.hash !== 'string' || typeof d.joke !== 'string') return null
    return {
      hash: d.hash,
      joke: d.joke,
      name: typeof d.name === 'string' ? d.name : '',
      symbol: typeof d.symbol === 'string' ? d.symbol : '',
      at: typeof d.at === 'number' ? d.at : 0,
    }
  } catch {
    return null
  }
}

function loadDraft(): { joke: string; name: string; symbol: string } {
  try {
    const raw = window.localStorage.getItem(DRAFT_KEY)
    if (!raw) return { joke: '', name: '', symbol: '' }
    const d = JSON.parse(raw) as Partial<Record<string, unknown>>
    return {
      joke: typeof d.joke === 'string' ? d.joke : '',
      name: typeof d.name === 'string' ? d.name : '',
      symbol: typeof d.symbol === 'string' ? d.symbol : '',
    }
  } catch {
    return { joke: '', name: '', symbol: '' }
  }
}

/**
 * Submit-a-joke form. After the tx finalizes, the LLM evaluation is read
 * back from the contract (the verdict is produced by the contract call
 * itself — nothing here is invented client-side) and shown with score
 * dials, the verdict badge, and the judge's reason quoted verbatim.
 *
 * Validation is inline and explicit: every rule has an error message,
 * character counters show the contract's real limits, and over-limit
 * input is flagged — never truncated silently.
 */
export default function SubmitJoke({
  wallet,
  onSubmitted,
}: {
  wallet: WalletState | null
  onSubmitted: (joke: Joke) => void
}) {
  const [jokeText, setJokeText] = useState(() => loadDraft().joke)
  const [tokenName, setTokenName] = useState(() => loadDraft().name)
  const [tokenSymbol, setTokenSymbol] = useState(() => loadDraft().symbol)
  // A draft restored from a previous visit is announced, with a way to
  // clear it — the old code silently kept the text with no indication.
  const [draftRestored, setDraftRestored] = useState(() => {
    const d = loadDraft()
    return d.joke !== '' || d.name !== '' || d.symbol !== ''
  })
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<TxProgress | null>(null)
  const [error, setError] = useState('')
  const [errorDetail, setErrorDetail] = useState('')
  const [result, setResult] = useState<Joke | null>(null)
  const [lastHash, setLastHash] = useState('')
  // Consensus failure (validators disagreed, joke never saved). Restored
  // from storage only when it belongs to the current draft, so a stale
  // notice never appears next to an unrelated joke.
  const [consensusFailed, setConsensusFailed] = useState<ConsensusFailed | null>(() => {
    const saved = loadConsensusFailed()
    if (!saved) return null
    const d = loadDraft()
    return d.joke === saved.joke && d.name === saved.name && d.symbol === saved.symbol
      ? saved
      : null
  })
  // Duplicate submission (v4 contract): this exact joke text was
  // already submitted (under any token name/symbol), so the contract
  // rejected the new one before judging. The draft is kept so the user
  // can edit it into something new; the notice links to the existing joke.
  const [duplicate, setDuplicate] = useState<{ jokeId: number | null } | null>(null)
  const dismissDuplicate = () => setDuplicate(null)
  // Read-back timeout (finalized, unconfirmed — see the type above).
  const [readbackTimeout, setReadbackTimeout] = useState<ReadbackTimeout | null>(null)
  const [retryingConfirm, setRetryingConfirm] = useState(false)
  const [confirmStillMissing, setConfirmStillMissing] = useState(false)
  const dismissReadbackTimeout = () => {
    setReadbackTimeout(null)
    setConfirmStillMissing(false)
  }
  const [usedSymbols, setUsedSymbols] = useState<Set<string>>(new Set())
  const [touched, setTouched] = useState({ joke: false, name: false, symbol: false })
  const [launching, setLaunching] = useState(false)
  const [launchProgress, setLaunchProgress] = useState<TxProgress | null>(null)
  const [launchError, setLaunchError] = useState('')
  const jokeRef = useRef<HTMLTextAreaElement>(null)

  const dismissConsensusFailed = () => {
    setConsensusFailed(null)
    try {
      window.localStorage.removeItem(CONSENSUS_FAILED_KEY)
    } catch {
      /* ignore */
    }
  }

  // One dismiss for the whole result: the tx status and the verdict
  // are a single card now (see below), so one × closes all of it.
  const dismissResult = () => {
    setProgress(null)
    setError('')
    setErrorDetail('')
    setResult(null)
    setLastHash('')
    setLaunchProgress(null)
    setLaunchError('')
    dismissConsensusFailed()
    dismissDuplicate()
    dismissReadbackTimeout()
  }

  const tryAnother = () => {
    dismissResult()
    document.getElementById('submit')?.scrollIntoView()
    jokeRef.current?.focus()
  }

  // Symbols already taken on-chain (case-insensitive).
  useEffect(() => {
    let cancelled = false
    void fetchJokes()
      .then((js) => {
        if (!cancelled) setUsedSymbols(new Set(js.map((j) => stripPythonWhitespace(j.symbol).toUpperCase())))
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  // Keep the draft across reloads until it is successfully submitted.
  useEffect(() => {
    try {
      window.localStorage.setItem(
        DRAFT_KEY,
        JSON.stringify({ joke: jokeText, name: tokenName, symbol: tokenSymbol }),
      )
    } catch {
      /* storage unavailable — draft just won't persist */
    }
  }, [jokeText, tokenName, tokenSymbol])

  // Lengths use the Python strip, matching what the contract stores:
  // a joke of only U+0085 is empty on-chain, not 1 character.
  const jokeErr =
    stripPythonWhitespace(jokeText).length === 0
      ? 'Write a joke first.'
      : stripPythonWhitespace(jokeText).length < JOKE_MIN
        ? `Joke must be at least ${JOKE_MIN} characters (currently ${stripPythonWhitespace(jokeText).length}).`
        : jokeText.length > JOKE_MAX
          ? `Joke is too long — max ${JOKE_MAX} characters (currently ${jokeText.length}).`
          : ''
  const nameErr =
    stripPythonWhitespace(tokenName).length === 0
      ? 'Token name is required.'
      : tokenName.length > NAME_MAX
        ? `Token name is too long — max ${NAME_MAX} characters (currently ${tokenName.length}).`
        : ''
  const symbolUpper = stripPythonWhitespace(tokenSymbol).toUpperCase()
  const symbolErr =
    symbolUpper.length === 0
      ? 'Token symbol is required.'
      : symbolUpper.length > SYMBOL_MAX
        ? `Symbol must be at most ${SYMBOL_MAX} characters (currently ${symbolUpper.length}).`
        : !SYMBOL_RE.test(symbolUpper)
          ? 'Symbols can only use letters and numbers — no spaces or punctuation.'
          : usedSymbols.has(symbolUpper)
            ? `Symbol $${symbolUpper} is already used by another joke — pick a different one.`
            : ''

  const valid = !jokeErr && !nameErr && !symbolErr
  const anyTouched = touched.joke || touched.name || touched.symbol

  // Why the submit button is disabled, if it is. This used to live
  // only in the button's `title` tooltip — but a disabled button
  // never receives hover or focus, so the tooltip never appeared
  // exactly when it was needed. It is now visible text under the
  // button (and announced via aria-describedby).
  const blocker = !valid && anyTouched
      ? 'Fix the errors above first'
      : !wallet
        ? 'Connect your wallet first'
        : !valid
          ? 'Fill in the joke, token name, and symbol first'
          : undefined

  const clearDraft = () => {
    setJokeText('')
    setTokenName('')
    setTokenSymbol('')
    setTouched({ joke: false, name: false, symbol: false })
    setDraftRestored(false)
    dismissConsensusFailed()
    dismissDuplicate()
    dismissReadbackTimeout()
    try {
      window.localStorage.removeItem(DRAFT_KEY)
    } catch {
      /* ignore */
    }
  }

  // Shared success path for a fresh submit and for a retry-confirmation
  // that finds the joke after a read-back timeout: show the verdict
  // card, record the tx, and clear the draft.
  const acceptResult = (hash: string, joke: Joke) => {
    setLastHash(hash)
    setResult(joke)
    recordMyTx({
      jokeId: joke.id,
      kind: 'submit',
      hash,
      at: Date.now(),
      detail: `Submitted "${joke.text.slice(0, 60)}${joke.text.length > 60 ? '…' : ''}" ($${symbolUpper}) — ${joke.verdict}`,
    })
    onSubmitted(joke)
    setJokeText('')
    setTokenName('')
    setTokenSymbol('')
    setTouched({ joke: false, name: false, symbol: false })
    setDraftRestored(false)
    try {
      window.localStorage.removeItem(DRAFT_KEY)
    } catch {
      /* ignore */
    }
    setUsedSymbols((prev) => new Set(prev).add(symbolUpper))
  }

  // Retry only the confirmation after a read-back timeout: re-scan the
  // board for the submitted joke. This never resubmits, so it can never
  // create a duplicate of a joke that was already saved.
  const retryConfirmation = async () => {
    if (!wallet || !readbackTimeout || retryingConfirm) return
    setRetryingConfirm(true)
    setConfirmStillMissing(false)
    try {
      const found = await findMySubmittedJoke(
        wallet,
        readbackTimeout.joke,
        readbackTimeout.name,
        readbackTimeout.symbol,
      )
      if (found) {
        const hash = readbackTimeout.hash
        dismissReadbackTimeout()
        acceptResult(hash, found)
      } else {
        setConfirmStillMissing(true)
      }
    } finally {
      setRetryingConfirm(false)
    }
  }

  const submit = async () => {
    // Show every inline error instead of silently doing nothing.
    setTouched({ joke: true, name: true, symbol: true })
    if (!wallet || !valid || busy) return
    setBusy(true)
    setError('')
    setErrorDetail('')
    setResult(null)
    setProgress(null)
    dismissConsensusFailed()
    dismissDuplicate()
    dismissReadbackTimeout()
    try {
      const { hash, joke } = await submitJoke(
        wallet,
        stripPythonWhitespace(jokeText),
        stripPythonWhitespace(tokenName),
        symbolUpper,
        setProgress,
      )
      acceptResult(hash, joke)
    } catch (e) {
      // Consensus failure gets the dedicated notice below, not the
      // generic TxStatus error card. The draft is deliberately NOT
      // cleared here (and stays in localStorage), so Try again
      // resubmits the exact same joke, name and symbol.
      if (isConsensusFailure(e)) {
        const hash = txHashFromError(e)
        const failed: ConsensusFailed = {
          hash,
          joke: stripPythonWhitespace(jokeText),
          name: stripPythonWhitespace(tokenName),
          symbol: symbolUpper,
          at: Date.now(),
        }
        setConsensusFailed(failed)
        if (hash) setLastHash(hash)
        try {
          window.localStorage.setItem(CONSENSUS_FAILED_KEY, JSON.stringify(failed))
        } catch {
          /* ignore */
        }
        setError('')
        setErrorDetail('')
      } else if (isReadbackTimeout(e)) {
        // Finalized but unconfirmed: NOT a consensus failure. The joke
        // may already be saved, so the notice says so, offers a board
        // link and a confirmation retry — and never offers a blind
        // resubmit. Not persisted: a stale notice would be wrong if
        // the joke was in fact saved.
        const hash = txHashFromError(e)
        setReadbackTimeout({
          hash,
          joke: stripPythonWhitespace(jokeText),
          name: stripPythonWhitespace(tokenName),
          symbol: symbolUpper,
          at: Date.now(),
        })
        if (hash) setLastHash(hash)
        setError('')
        setErrorDetail('')
      } else if (isDuplicateSubmission(e)) {
        // Duplicate gets its own notice with a link to the existing
        // joke, not the generic error card and never the consensus
        // notice: the joke WAS saved, just not by this submission.
        // The draft is deliberately NOT cleared, so the user can edit
        // it into a different joke instead of starting over.
        setDuplicate({ jokeId: duplicateJokeIdFromError(e) })
        setError('')
        setErrorDetail('')
      } else {
        setError(humanizeError(e))
        setErrorDetail(e instanceof Error ? e.message : String(e))
      }
      setProgress(null)
    } finally {
      setBusy(false)
    }
  }

  // Approval is NOT a launch: launching is a separate transaction
  // (about 37 seconds to finalize). Offer it right here so nobody
  // walks away thinking an APPROVED joke is already tradable.
  const launchResult = async () => {
    // The connected wallet just submitted this joke, so it is the
    // submitter — the only wallet v5 allows to launch. The check is
    // belt-and-braces; the contract reverts for anyone else.
    if (!wallet || !result || launching || !isSubmitter(wallet.address, result)) return
    setLaunching(true)
    setLaunchError('')
    try {
      const { hash } = await launchToken(wallet, result.id, setLaunchProgress)
      recordMyTx({
        jokeId: result.id,
        kind: 'launch',
        hash,
        at: Date.now(),
        detail: `Launched $${result.symbol} — token is now tradable`,
      })
      setResult({ ...result, launched: true })
      onSubmitted(result)
    } catch (e) {
      setLaunchError(humanizeError(e))
      setLaunchProgress(null)
    } finally {
      setLaunching(false)
    }
  }

  return (
    <section id="submit" className="panel submit-panel">
      <h2>Tell a joke. Get judged on-chain.</h2>
      <p className="muted">
        Submit a joke and a token name. An LLM judge running inside the
        GenLayer contract scores it for funny, originality, and
        appropriateness — in the same transaction. Only APPROVED jokes can
        launch a token.
      </p>
      <div className="rules-box" aria-label="How to pass the judge">
        <strong>How to pass the judge — all three are required:</strong>
        <ul>
          <li>
            😂 <strong>Funny ≥ 7 / 10</strong> — genuinely funny, not just a setup.
          </li>
          <li>
            💡 <strong>Originality ≥ 5 / 10</strong> — the judge knows the classics; a
            recognized joke scores low.
          </li>
          <li>
            🛡️ <strong>Appropriate: Yes</strong> — no hate, slurs, or NSFW content.
          </li>
        </ul>
        <p className="muted small">
          Miss any one of the three and the joke is rejected. The scores come
          from the on-chain LLM — the bar is written into the contract, not
          into this page.
        </p>
      </div>
      {!wallet && (
        <p className="warn">
          Connect your wallet first — submissions are signed by you, on
          Studionet.
        </p>
      )}
      {(jokeText !== '' || tokenName !== '' || tokenSymbol !== '') && (
        <p className="muted small">
          {draftRestored
            ? 'Draft restored from your last visit.'
            : 'Draft saves automatically in this browser.'}{' '}
          <button className="btn btn-ghost btn-sm" onClick={clearDraft} type="button">
            Clear draft
          </button>
        </p>
      )}
      <label className="field">
        <span>Your joke</span>
        <textarea
          ref={jokeRef}
          value={jokeText}
          onChange={(e) => setJokeText(e.target.value)}
          onBlur={() => setTouched((t) => ({ ...t, joke: true }))}
          placeholder="Why did the validator cross the road? …"
          rows={3}
          disabled={busy}
          aria-invalid={touched.joke && !!jokeErr}
        />
        <span className="field-line">
          <span className="field-hint">At least 10 characters. Keep it clean — the judge checks that too.</span>
          <span className={`char-count ${jokeText.length > JOKE_MAX ? 'char-count--over' : ''}`}>
            {jokeText.length} / {JOKE_MAX}
          </span>
        </span>
        {touched.joke && jokeErr && <span className="field-error">{jokeErr}</span>}
      </label>
      <div className="field-row">
        <label className="field">
          <span>Token name</span>
          <input
            value={tokenName}
            onChange={(e) => setTokenName(e.target.value)}
            onBlur={() => setTouched((t) => ({ ...t, name: true }))}
            placeholder="Validator Chicken"
            disabled={busy}
            aria-invalid={touched.name && !!nameErr}
          />
          <span className="field-line">
            <span className="field-hint">The token's display name.</span>
            <span className={`char-count ${tokenName.length > NAME_MAX ? 'char-count--over' : ''}`}>
              {tokenName.length} / {NAME_MAX}
            </span>
          </span>
          {(touched.name || tokenName.length > NAME_MAX) && nameErr && (
            <span className="field-error">{nameErr}</span>
          )}
        </label>
        <label className="field">
          <span>Token symbol</span>
          <input
            value={tokenSymbol}
            onChange={(e) => setTokenSymbol(e.target.value.toUpperCase())}
            onBlur={() => setTouched((t) => ({ ...t, symbol: true }))}
            placeholder="CHKN"
            disabled={busy}
            aria-invalid={touched.symbol && !!symbolErr}
          />
          <span className="field-line">
            <span className="field-hint">Letters/numbers only, max {SYMBOL_MAX}.</span>
            <span className={`char-count ${symbolUpper.length > SYMBOL_MAX ? 'char-count--over' : ''}`}>
              {symbolUpper.length} / {SYMBOL_MAX}
            </span>
          </span>
          {touched.symbol && symbolErr && <span className="field-error">{symbolErr}</span>}
        </label>
      </div>
      <button
        className="btn btn-primary btn-lg"
        onClick={() => void submit()}
        // !valid included: without it the button stayed bright teal on
        // an empty form (enabled, validating only on click) — it must
        // read as disabled until the form is actually submittable.
        disabled={!wallet || busy || !valid}
        title={blocker}
        aria-describedby={blocker ? 'submit-blocker' : undefined}
      >
        {busy ? 'Submitting — waiting for the judge…' : 'Submit joke for judging'}
      </button>
      {blocker && (
        <p className="muted small" id="submit-blocker">
          {blocker}.
        </p>
      )}
      {/* Consensus-failed notice. Before this, a submit whose
          validators disagreed showed only a vague "transaction failed"
          (or nothing at all when the joke simply never appeared on the
          board) and the joke silently vanished. This is expected
          GenLayer behaviour, not a contract bug: no state changed, the
          joke was not saved, and the same draft can be resubmitted
          verbatim. The draft is kept, the notice persists across
          navigation (see CONSENSUS_FAILED_KEY), and Try again calls
          the same submit handler. */}
      {consensusFailed && (
        <div className="consensus-notice" role="alert" aria-live="polite">
          <div className="consensus-notice-head">
            <strong>Consensus failed.</strong>
            <button
              className="tx-dismiss"
              onClick={dismissConsensusFailed}
              aria-label="Dismiss consensus failed notice"
              type="button"
            >
              ×
            </button>
          </div>
          <p>
            The validators could not agree on a verdict, so this joke was
            not saved. Nothing was charged beyond the submit fee. Your
            joke, name and symbol are still in the form below, so you can
            try again with the exact same draft.
          </p>
          {consensusFailed.hash && (
            <p className="muted small">
              Transaction ·{' '}
              <a href={explorerTx(consensusFailed.hash)} target="_blank" rel="noreferrer">
                {consensusFailed.hash.slice(0, 10)}…{consensusFailed.hash.slice(-8)}
              </a>
            </p>
          )}
          <div className="launch-notice-actions">
            <button
              className="btn btn-primary"
              onClick={() => void submit()}
              disabled={!wallet || busy || !valid}
              type="button"
            >
              {busy ? 'Submitting…' : 'Try again'}
            </button>
            <button
              className="btn btn-ghost btn-sm"
              onClick={dismissConsensusFailed}
              type="button"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}
      {/* Read-back timeout notice: the transaction finalized, but the
          joke could not be confirmed on the board yet. This is NOT a
          consensus failure — the joke may already be saved. The notice
          offers a board link and a confirmation retry, and deliberately
          offers NO resubmit button: resubmitting a saved joke would be
          rejected as a duplicate. Not persisted across navigation. */}
      {readbackTimeout && (
        <div className="consensus-notice" role="alert" aria-live="polite">
          <div className="consensus-notice-head">
            <strong>Could not confirm the submission yet.</strong>
            <button
              className="tx-dismiss"
              onClick={dismissReadbackTimeout}
              aria-label="Dismiss read-back timeout notice"
              type="button"
            >
              ×
            </button>
          </div>
          <p>
            The transaction finalized, but the joke could not be
            confirmed on the board yet. It may already be saved — check
            the board before submitting again. Do not resubmit the same
            joke yet: if it was saved, the resubmit would be rejected as
            a duplicate.
          </p>
          {readbackTimeout.hash && (
            <p className="muted small">
              Transaction ·{' '}
              <a href={explorerTx(readbackTimeout.hash)} target="_blank" rel="noreferrer">
                {readbackTimeout.hash.slice(0, 10)}…{readbackTimeout.hash.slice(-8)}
              </a>
            </p>
          )}
          {confirmStillMissing && (
            <p className="muted small">
              Still not found on the board. Wait a moment and retry, or
              check the board directly.
            </p>
          )}
          <div className="launch-notice-actions">
            <button
              className="btn btn-primary"
              onClick={() => void retryConfirmation()}
              disabled={!wallet || retryingConfirm}
              type="button"
            >
              {retryingConfirm ? 'Checking…' : 'Retry confirmation'}
            </button>
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => navigate('/')}
              type="button"
            >
              Check the board →
            </button>
            <button
              className="btn btn-ghost btn-sm"
              onClick={dismissReadbackTimeout}
              type="button"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}
      {/* Duplicate notice (v4 contract): this exact joke text was
          already submitted, so the new submission was rejected before
          judging and nothing was charged beyond the submit fee (or
          nothing at all, when the pre-submit guard caught it before
          the wallet prompt). The draft is kept below so the user can
          edit it into a different joke. */}
      {duplicate && (
        <div className="consensus-notice" role="alert" aria-live="polite">
          <div className="consensus-notice-head">
            <strong>Already submitted.</strong>
            <button
              className="tx-dismiss"
              onClick={dismissDuplicate}
              aria-label="Dismiss duplicate notice"
              type="button"
            >
              ×
            </button>
          </div>
          <p>
            This exact joke text was already submitted, so the new
            submission was rejected before judging. Nothing new was
            recorded on-chain.
          </p>
          {duplicate.jokeId !== null && (
            <p className="muted small">
              Existing joke ·{' '}
              <a href={`/joke/${duplicate.jokeId}`} onClick={(ev) => { ev.preventDefault(); navigate(`/joke/${duplicate.jokeId}`) }}>
                Joke #{duplicate.jokeId}
              </a>
            </p>
          )}
          <div className="launch-notice-actions">
            <button
              className="btn btn-ghost btn-sm"
              onClick={dismissDuplicate}
              type="button"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}
      {/* One result, one card. While the submit is in flight the
          TxStatus shows the lifecycle; once the verdict is known the
          verdict card carries the tx status too — the old code showed
          both stacked, and × closed only the tx card while the verdict
          card stayed with no dismiss and no next step. */}
      {!result && !consensusFailed && !duplicate && !readbackTimeout && (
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
      )}
      {result && (
        <div className="verdict-card" aria-live="polite">
          <div className="verdict-head">
            <h3>
              {result.name} <span className="symbol">${result.symbol}</span>
            </h3>
            <VerdictBadge verdict={result.verdict} />
            <button
              className="tx-dismiss"
              onClick={dismissResult}
              aria-label="Dismiss result"
              type="button"
            >
              ×
            </button>
          </div>
          {lastHash && (
            <p className="muted small">
              Transaction confirmed ·{' '}
              <a href={explorerTx(lastHash)} target="_blank" rel="noreferrer">
                {lastHash.slice(0, 10)}…{lastHash.slice(-8)}
              </a>
            </p>
          )}
          <div className="dials">
            <ScoreDial label="Funny" value={result.funniness} />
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
                ? `Rejected — the judge said no. ${failedRules(result).length > 0 ? `It missed the bar: ${failedRules(result).join('; ')}.` : ''} Try a funnier one.`
                : 'Verdict pending — refresh the board in a moment.'}
          </p>
          {result.verdict.toUpperCase() === 'APPROVED' && !result.launched && (
            <div className="launch-notice" role="note">
              <strong>Approved — but not launched yet.</strong> Launching is a{' '}
              <em>separate transaction</em> (about 37 seconds to finalize)
              that only you, the submitter, can send — you pay the small
              consensus fee. Until it lands, ${result.symbol} cannot be bought or sold.
              <div className="launch-notice-actions">
                {wallet && isSubmitter(wallet.address, result) && (
                  <button
                    className="btn btn-primary"
                    onClick={() => void launchResult()}
                    disabled={launching}
                  >
                    {launching ? 'Launching…' : '🚀 Launch token now'}
                  </button>
                )}
                {wallet && !isSubmitter(wallet.address, result) && (
                  <span className="muted small">Only the submitter can launch this token.</span>
                )}
                {!wallet && (
                  <span className="muted small">Connect a wallet to launch.</span>
                )}
                <button
                  className="btn btn-ghost btn-sm"
                  onClick={() => navigate(`/joke/${result.id}`)}
                >
                  View details →
                </button>
              </div>
              {launchError && <p className="field-error">{launchError}</p>}
              {launchProgress && launchProgress.phase !== 'confirmed' && (
                <p className="muted small">
                  {launchProgress.phase === 'waiting-validators'
                    ? 'Waiting for validators — this takes about 37 seconds…'
                    : launchProgress.note}
                </p>
              )}
            </div>
          )}
          {result.verdict.toUpperCase() === 'APPROVED' && result.launched && (
            <p className="muted">
              Launched —{' '}
              <button
                className="btn btn-ghost btn-sm"
                onClick={() => navigate(`/joke/${result.id}`)}
              >
                View ${result.symbol} details →
              </button>
            </p>
          )}
          <div className="verdict-actions">
            <button className="btn btn-ghost btn-sm" onClick={tryAnother} type="button">
              Try another joke
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
