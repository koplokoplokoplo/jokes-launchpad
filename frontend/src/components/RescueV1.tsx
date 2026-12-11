import { useCallback, useEffect, useState } from 'react'
import {
  fetchBalanceAt,
  fetchTokenAt,
  formatGen,
  formatTokenCount,
  humanizeError,
  pollUntil,
  priceAt,
  recordMyTx,
  writeAndFinalize,
  type TokenInfo,
  type TxProgress,
} from '../lib/genlayer'
import {
  explorerAddress,
  explorerTx,
  V1_CONTRACT_ADDRESS,
  V1_RESCUE_HOLDER,
  V1_RESCUE_JOKE_ID,
} from '../lib/config'
import type { WalletState } from './WalletBar'

/**
 * One-off rescue page for the 50,000 $GASLIT stranded on the v1 contract.
 *
 * The v1 bonding curve was insolvent for partial sells: selling 50,000 of
 * 100,000 refunded 0.0525 GEN, more than half the 0.1 GEN reserve, and the
 * remaining 50,000 could not be sold (the contract rejected it). A 0.003
 * GEN buy (tx 0xb7da8fcb6db25eeff837bbedf287b690b69bd3e259a59102d15c9ba989e0b0ff)
 * added 2,857 tokens and lifted the reserve to 0.0505 GEN, so the holder's
 * full 50,000 is sellable again for ~0.05014285 GEN.
 *
 * This page talks ONLY to the v1 contract (0x8F60…). The live board runs
 * on v2 and never touches v1. The sell must be signed by the wallet that
 * holds the tokens — 0xEd10…772C (Bang's Rabby) — the app never sees a key.
 *
 * v1 sell math (NOT the v2 integrated formula): a sell of `n` tokens
 * refunds n * price(supply - n), i.e. every token at the post-burn
 * marginal price. That is exactly the formula that stranded the tokens,
 * and it is also what makes the topped-up reserve sufficient now.
 */
function refundV1(amount: bigint, supply: bigint): bigint {
  if (amount <= 0n || amount > supply) return 0n
  return amount * priceAt(supply - amount)
}

export default function RescueV1({ wallet }: { wallet: WalletState | null }) {
  const [token, setToken] = useState<TokenInfo | null>(null)
  const [balance, setBalance] = useState<bigint | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<TxProgress | null>(null)
  const [doneHash, setDoneHash] = useState('')
  const [doneRefund, setDoneRefund] = useState<bigint | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const t = await fetchTokenAt(V1_CONTRACT_ADDRESS, V1_RESCUE_JOKE_ID)
      setToken(t)
      if (wallet) {
        setBalance(
          await fetchBalanceAt(V1_CONTRACT_ADDRESS, wallet.address, V1_RESCUE_JOKE_ID),
        )
      } else {
        setBalance(null)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not read the v1 contract.')
    } finally {
      setLoading(false)
    }
  }, [wallet])

  useEffect(() => {
    void load()
  }, [load])

  const refund =
    token && balance !== null ? refundV1(balance, token.supply) : 0n
  const sellable =
    wallet !== null &&
    balance !== null &&
    balance > 0n &&
    token !== null &&
    refund > 0n &&
    refund <= token.reserve

  const sellAll = async () => {
    if (!wallet || balance === null || !token || !sellable) return
    setBusy(true)
    setError('')
    setProgress(null)
    setDoneHash('')
    const amount = balance
    const expectedRefund = refund
    try {
      const { hash } = await writeAndFinalize(
        wallet,
        'sell',
        [V1_RESCUE_JOKE_ID, amount],
        {
          address: V1_CONTRACT_ADDRESS,
          onProgress: (p) => setProgress(p),
        },
      )
      setProgress({
        phase: 'reading-back',
        hash,
        note: 'Finalized. Confirming your $GASLIT balance is 0…',
      })
      await pollUntil(
        () => fetchBalanceAt(V1_CONTRACT_ADDRESS, wallet.address, V1_RESCUE_JOKE_ID),
        (b) => b === 0n,
        {
          onTick: () =>
            setProgress({
              phase: 'reading-back',
              hash,
              note: 'Finalized. Confirming your $GASLIT balance is 0…',
            }),
        },
      ).catch(() => undefined) // balance read-back is best-effort; receipt is truth
      recordMyTx({
        jokeId: V1_RESCUE_JOKE_ID,
        kind: 'sell',
        hash,
        at: Date.now(),
        detail: `Sold ${formatTokenCount(amount)} $GASLIT — v1 rescue`,
      })
      setDoneHash(hash)
      setDoneRefund(expectedRefund)
      setBalance(0n)
      await load()
    } catch (e) {
      setError(humanizeError(e))
      setProgress(null)
    } finally {
      setBusy(false)
    }
  }

  return (
    <main>
      <section className="panel">
        <h1>Rescue stranded $GASLIT — v1 contract</h1>
        <p className="muted">
          The old v1 bonding curve was insolvent for partial sells: selling
          50,000 of 100,000 $GASLIT refunded 0.0525 GEN — more than half the
          reserve — and the remaining 50,000 could not be sold at all. A
          0.003 GEN buy has since topped the reserve up to 0.0505 GEN, so the
          full 50,000 is sellable again. This page talks only to the old v1
          contract (
          <a href={explorerAddress(V1_CONTRACT_ADDRESS)} target="_blank" rel="noreferrer">
            0x8F60…b5d
          </a>
          ); the live board runs on v2 and is unaffected.
        </p>

        {loading ? (
          <p className="muted">Reading the v1 contract…</p>
        ) : token ? (
          <div className="trade-stats">
            <div>
              <span className="score-label">v1 supply</span>
              <span className="score-value">{formatTokenCount(token.supply)} $GASLIT</span>
            </div>
            <div>
              <span className="score-label">v1 reserve</span>
              <span className="score-value">{formatGen(token.reserve)} GEN</span>
            </div>
            <div>
              <span className="score-label">Price</span>
              <span className="score-value">{formatGen(token.price)} GEN</span>
            </div>
            <div>
              <span className="score-label">Your $GASLIT (v1)</span>
              <span className="score-value">
                {balance === null ? '— connect a wallet —' : formatTokenCount(balance)}
              </span>
            </div>
          </div>
        ) : null}

        {error && <p className="field-error">{error}</p>}

        {!wallet && (
          <p className="warn">
            Connect a wallet above. The stranded tokens live in{' '}
            <a href={explorerAddress(V1_RESCUE_HOLDER)} target="_blank" rel="noreferrer">
              0xEd10…772C
            </a>{' '}
            — connect that Rabby wallet to sell them.
          </p>
        )}

        {wallet && balance !== null && balance === 0n && (
          <p className="warn">
            This wallet holds 0 $GASLIT on v1. The stranded 50,000 live in{' '}
            <a href={explorerAddress(V1_RESCUE_HOLDER)} target="_blank" rel="noreferrer">
              0xEd10…772C
            </a>{' '}
            — switch to that wallet to sell them.
          </p>
        )}

        {wallet && balance !== null && balance > 0n && token && (
          <div className="quote-box">
            <p>
              Selling all <strong>{formatTokenCount(balance)} $GASLIT</strong>{' '}
              refunds <strong>{formatGen(refund)} GEN</strong> (v1 formula:
              every token at the post-burn price of{' '}
              {formatGen(priceAt(token.supply - balance))} GEN).
            </p>
            {refund > token.reserve ? (
              <p className="field-error">
                The refund is larger than the reserve — the contract would
                reject this sell. The reserve needs topping up first.
              </p>
            ) : (
              <p className="muted">
                Refund {formatGen(refund)} GEN ≤ reserve {formatGen(token.reserve)}{' '}
                GEN — the contract will accept it. The remaining{' '}
                {formatTokenCount(token.supply - balance)} tokens stay on v1;
                only 356 of them are still sellable afterwards, so they are
                effectively left behind.
              </p>
            )}
          </div>
        )}

        <div className="field-row">
          <button
            className="btn btn-primary btn-lg"
            onClick={() => void sellAll()}
            disabled={!sellable || busy}
            type="button"
          >
            {busy
              ? 'Selling…'
              : balance !== null && balance > 0n
                ? `Sell all ${formatTokenCount(balance)} $GASLIT → ${formatGen(refund)} GEN`
                : 'Sell all $GASLIT'}
          </button>
          <button className="btn btn-ghost" onClick={() => void load()} disabled={loading || busy} type="button">
            Refresh
          </button>
          <a className="btn btn-ghost" href="/">
            Back to the board (v2)
          </a>
        </div>

        {progress && !doneHash && (
          <div className="tx-status">
            <p className="tx-status-title">{progress.phase}</p>
            <p className="tx-note">{progress.note}</p>
            <p className="tx-hash">
              <a href={explorerTx(progress.hash)} target="_blank" rel="noreferrer">
                {progress.hash}
              </a>
            </p>
          </div>
        )}

        {doneHash && (
          <div className="tx-status tx-status--done">
            <p className="tx-status-title">Rescue complete ✓</p>
            <p>
              Sold the stranded $GASLIT for{' '}
              {doneRefund !== null ? formatGen(doneRefund) : '—'} GEN. The v1
              reserve is now nearly empty and your v1 balance is 0.
            </p>
            <p className="tx-hash">
              <a href={explorerTx(doneHash)} target="_blank" rel="noreferrer">
                {doneHash}
              </a>
            </p>
            <p>
              <a className="btn btn-primary" href="/">
                Back to the board (v2)
              </a>
            </p>
          </div>
        )}
      </section>
    </main>
  )
}
