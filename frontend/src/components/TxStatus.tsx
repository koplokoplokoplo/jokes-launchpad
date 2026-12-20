import { useState } from 'react'
import type { TxProgress } from '../lib/genlayer'
import { explorerTx } from '../lib/config'

const PHASE_LABEL: Record<TxProgress['phase'], string> = {
  submitted: 'Submitted',
  'waiting-validators': 'Waiting for validators',
  finalized: 'Finalized',
  'reading-back': 'Reading back on-chain state',
  confirmed: 'Confirmed',
}

const PHASE_STEP: Record<TxProgress['phase'], number> = {
  submitted: 1,
  'waiting-validators': 2,
  finalized: 3,
  'reading-back': 4,
  confirmed: 5,
}

/**
 * Full tx lifecycle display: submitted → waiting for validators →
 * finalized → reading back → confirmed, with explorer link. Errors show
 * one plain-English line; the raw error lives inside Details.
 */
export default function TxStatus({
  progress,
  error,
  errorDetail,
  detail,
  onDismiss,
}: {
  progress: TxProgress | null
  error: string
  errorDetail: string
  /** Result line shown once confirmed, e.g. "Buy confirmed — you sent 0.01 GEN. Your current balance is 9,950 $GASLIT." */
  detail?: string
  onDismiss: () => void
}) {
  const [showDetail, setShowDetail] = useState(false)
  if (!progress && !error) return null
  const step = progress ? PHASE_STEP[progress.phase] : 0
  const done = progress?.phase === 'confirmed'
  return (
    <div
      className={`tx-status ${error ? 'tx-status--error' : done ? 'tx-status--done' : ''}`}
      role="status"
    >
      <div className="tx-status-head">
        <span className="tx-status-title">
          {error
            ? 'Transaction failed'
            : done
              ? 'Transaction confirmed'
              : 'Transaction in progress'}
        </span>
        <button className="tx-dismiss" onClick={onDismiss} aria-label="Dismiss">
          ×
        </button>
      </div>
      {progress && (
        <>
          <div className="tx-steps" aria-label="Transaction progress">
            {(['submitted', 'waiting-validators', 'finalized', 'reading-back', 'confirmed'] as const).map(
              (p, i) => (
                <span
                  key={p}
                  className={`tx-step ${PHASE_STEP[p] <= step ? 'tx-step--on' : ''}`}
                  title={PHASE_LABEL[p]}
                >
                  {i + 1}
                </span>
              ),
            )}
          </div>
          <p className="tx-note">{progress.note}</p>
          {detail && done && <p className="tx-result">{detail}</p>}
          <p className="tx-hash">
            Tx:{' '}
            <a href={explorerTx(progress.hash)} target="_blank" rel="noreferrer">
              {progress.hash.slice(0, 10)}…{progress.hash.slice(-8)}
            </a>
          </p>
        </>
      )}
      {error && (
        <>
          <p className="tx-error">{error}</p>
          {errorDetail && (
            <details className="tx-details">
              <summary onClick={() => setShowDetail(!showDetail)}>
                Details
              </summary>
              <pre>{errorDetail}</pre>
            </details>
          )}
        </>
      )}
    </div>
  )
}
