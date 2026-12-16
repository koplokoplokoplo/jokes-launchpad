import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  fetchJokes,
  formatGen,
  formatTokenCount,
  humanizeError,
  isSubmitter,
  launchToken,
  recordMyTx,
  type Joke,
  type TxProgress,
} from '../lib/genlayer'
import { navigate } from '../lib/router'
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

type VerdictFilter = 'all' | 'approved' | 'rejected' | 'launched'

const BOARD_STATE_KEY = 'jokes-launchpad:board-state'
const BOARD_RESTORE_KEY = 'jokes-launchpad:board-restore'

const PAGE_SIZE = 9

interface BoardState {
  query: string
  verdictFilter: VerdictFilter
  sort: 'newest' | 'oldest'
  scrollY: number
  page: number
}

function loadBoardState(): BoardState {
  try {
    const raw = window.sessionStorage.getItem(BOARD_STATE_KEY)
    if (raw) {
      const d = JSON.parse(raw) as Partial<BoardState>
      return {
        query: typeof d.query === 'string' ? d.query : '',
        verdictFilter:
          d.verdictFilter === 'approved' ||
          d.verdictFilter === 'rejected' ||
          d.verdictFilter === 'launched'
            ? d.verdictFilter
            : 'all',
        sort: d.sort === 'oldest' ? 'oldest' : 'newest',
        scrollY: typeof d.scrollY === 'number' ? d.scrollY : 0,
        page: typeof d.page === 'number' && d.page >= 1 ? Math.floor(d.page) : 1,
      }
    }
  } catch {
    /* ignore */
  }
  return { query: '', verdictFilter: 'all', sort: 'newest', scrollY: 0, page: 1 }
}

// Compact page window: first page, last page, current ±1, with an
// ellipsis wherever pages are skipped (e.g. 1 … 4 5 6 … 9).
function pageWindow(totalPages: number, current: number): (number | '…')[] {
  if (totalPages <= 7) return Array.from({ length: totalPages }, (_, i) => i + 1)
  const keep = new Set<number>([1, totalPages, current - 1, current, current + 1])
  const pages = [...keep].filter((p) => p >= 1 && p <= totalPages).sort((a, b) => a - b)
  const out: (number | '…')[] = []
  for (let i = 0; i < pages.length; i++) {
    if (i > 0 && pages[i] > pages[i - 1] + 1) out.push('…')
    out.push(pages[i])
  }
  return out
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
  const [loading, setLoading] = useState(true)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')
  const [launchingId, setLaunchingId] = useState<number | null>(null)
  const [progress, setProgress] = useState<TxProgress | null>(null)
  const [txError, setTxError] = useState('')
  const [txErrorDetail, setTxErrorDetail] = useState('')
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null)
  // Filter/sort/search survive a trip to a detail page and back
  // (sessionStorage): "Back to the board" returns to the same view,
  // scroll position included, instead of a reset board.
  const [initialBoard] = useState(loadBoardState)
  const [query, setQuery] = useState(initialBoard.query)
  const [verdictFilter, setVerdictFilter] = useState<VerdictFilter>(initialBoard.verdictFilter)
  const [sort, setSort] = useState<'newest' | 'oldest'>(initialBoard.sort)
  const [page, setPage] = useState(initialBoard.page)

  useEffect(() => {
    try {
      const prev = loadBoardState()
      window.sessionStorage.setItem(
        BOARD_STATE_KEY,
        JSON.stringify({ query, verdictFilter, sort, page, scrollY: prev.scrollY }),
      )
    } catch {
      /* ignore */
    }
  }, [query, verdictFilter, sort, page])

  // A new search, filter, or sort is a new result set: back to page 1.
  // Skipped on mount so a restored page (e.g. back from a detail page)
  // is not clobbered.
  const firstFilterRun = useRef(true)
  useEffect(() => {
    if (firstFilterRun.current) {
      firstFilterRun.current = false
      return
    }
    setPage(1)
  }, [query, verdictFilter, sort])

  const openDetail = (id: number) => {
    try {
      window.sessionStorage.setItem(
        BOARD_STATE_KEY,
        JSON.stringify({ query, verdictFilter, sort, page, scrollY: window.scrollY }),
      )
      window.sessionStorage.setItem(BOARD_RESTORE_KEY, '1')
    } catch {
      /* ignore */
    }
    navigate(`/joke/${id}`)
  }

  // Restore scroll once, after the jokes render, when returning from a
  // detail page. A fresh visit (no restore flag) never jumps.
  useEffect(() => {
    if (!loaded) return
    let restore = false
    try {
      restore = window.sessionStorage.getItem(BOARD_RESTORE_KEY) === '1'
      if (restore) window.sessionStorage.removeItem(BOARD_RESTORE_KEY)
    } catch {
      /* ignore */
    }
    if (restore && initialBoard.scrollY > 0) {
      window.scrollTo(0, initialBoard.scrollY)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded])

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const list = await fetchJokes()
      setJokes(list)
      setLastRefresh(new Date())
      setLoaded(true)
    } catch (e) {
      // A board load is not a transaction — say so plainly instead of
      // the generic "Transaction failed" fallback.
      const msg = e instanceof Error ? e.message : String(e)
      setError(
        /failed to fetch|network|load failed|timeout|timed out|econnrefused|enotfound/i.test(msg)
          ? 'Could not reach the Studionet RPC — the board did not load. Check your connection and try Refresh.'
          : humanizeError(e),
      )
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load, refreshKey])

  useEffect(() => {
    const t = window.setInterval(() => void load(), 30_000)
    return () => window.clearInterval(t)
  }, [load])

  const launch = async (j: Joke) => {
    // Contract-side, only the submitter can launch (v5); the button
    // below is hidden for everyone else, this is a belt-and-braces
    // guard so a stale render can never send the doomed tx.
    if (!wallet || launchingId !== null || !isSubmitter(wallet.address, j)) return
    setLaunchingId(j.id)
    setTxError('')
    setTxErrorDetail('')
    try {
      const { hash } = await launchToken(wallet, j.id, setProgress)
      recordMyTx({
        jokeId: j.id,
        kind: 'launch',
        hash,
        at: Date.now(),
        detail: `Launched $${j.symbol} — token is now tradable`,
      })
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

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    let list = jokes.filter((j) => {
      if (verdictFilter === 'approved' && j.verdict.toUpperCase() !== 'APPROVED') return false
      if (verdictFilter === 'rejected' && j.verdict.toUpperCase() !== 'REJECTED') return false
      if (verdictFilter === 'launched' && !j.launched) return false
      if (q) {
        // Search covers the joke text, name, and symbol — plus the
        // judge's reason and the submitter address, which are the two
        // fields a reader actually remembers a joke by.
        const hay = `${j.text} ${j.name} ${j.symbol} ${j.reason} ${j.submitter}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
    list = [...list].sort((a, b) => (sort === 'newest' ? b.id - a.id : a.id - b.id))
    return list
  }, [jokes, query, verdictFilter, sort])

  const totalPages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE))
  // Auto-refresh can shrink the filtered list: clamp to the last page
  // instead of showing an empty page (never resets the user's page
  // while it is still in range).
  useEffect(() => {
    if (page > totalPages) setPage(totalPages)
  }, [page, totalPages])

  const pageStart = visible.length === 0 ? 0 : (page - 1) * PAGE_SIZE + 1
  const pageEnd = Math.min(visible.length, page * PAGE_SIZE)
  const pageJokes = visible.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)

  // Only a user-initiated page change scrolls to the board top;
  // returning from a detail page restores scrollY (see effect above).
  const goToPage = (next: number) => {
    const clamped = Math.min(Math.max(1, next), totalPages)
    if (clamped === page) return
    setPage(clamped)
    document.getElementById('board')?.scrollIntoView({ behavior: 'smooth' })
  }

  return (
    <section id="board" className="panel board-panel">
      <div className="board-head">
        <h2>The board</h2>
        <div className="board-stats">
          <span><strong>{loaded ? jokes.length : '…'}</strong> {loaded && jokes.length === 1 ? 'joke' : 'jokes'}</span>
          <span>
            <strong>{loaded ? approved : '…'}</strong> approved
            {loaded && <> (<strong>{launched}</strong> launched)</>}
          </span>
        </div>
        <button className="btn btn-ghost btn-sm" onClick={() => void load()} disabled={loading}>
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      {lastRefresh && (
        <p className="muted small">
          Live from the contract · last refresh{' '}
          {lastRefresh.toLocaleString('en-US', {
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
      {error && <p className="field-error">{error}</p>}
      {loading && !loaded && (
        <div className="board-skeleton" aria-label="Loading jokes from the contract">
          <p className="muted small">Loading jokes from the contract…</p>
          {[0, 1, 2].map((i) => (
            <div key={i} className="skeleton-card" aria-hidden="true">
              <div className="skeleton-line skeleton-line--wide" />
              <div className="skeleton-line" />
              <div className="skeleton-line skeleton-line--short" />
            </div>
          ))}
        </div>
      )}
      {loaded && jokes.length === 0 && !error && (
        <div className="empty-state">
          <p className="big-emoji">🎤</p>
          <p>
            <strong>No jokes yet.</strong> Be the first — submit a joke above
            and let the on-chain judge decide if it deserves a token.
          </p>
        </div>
      )}
      <div className="board-filters">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search jokes, names, symbols, judge reasons, authors…"
          aria-label="Search jokes"
        />
        <select
          value={verdictFilter}
          onChange={(e) => setVerdictFilter(e.target.value as VerdictFilter)}
          aria-label="Filter by verdict"
        >
          <option value="all">All verdicts</option>
          <option value="approved">Approved</option>
          <option value="rejected">Rejected</option>
          <option value="launched">Launched</option>
        </select>
        <select
          value={sort}
          onChange={(e) => setSort(e.target.value as 'newest' | 'oldest')}
          aria-label="Sort order"
        >
          <option value="newest">Newest first</option>
          <option value="oldest">Oldest first</option>
        </select>
        <span className="board-result-count" aria-live="polite">
          {loaded
            ? visible.length === 0
              ? `0 of ${jokes.length}`
              : `Showing ${pageStart}–${pageEnd} of ${visible.length}`
            : '…'}
        </span>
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
      {loaded && visible.length === 0 && jokes.length > 0 && (
        <div className="empty-state">
          <p>
            <strong>No jokes match.</strong> Try a different search or filter.
          </p>
        </div>
      )}
      <div className="joke-grid">
        {pageJokes.map((j) => (
          <article
            key={j.id}
            className={`joke-card joke-card--clickable ${selectedId === j.id ? 'joke-card--selected' : ''} ${j.launched ? 'joke-card--launched' : ''}`}
            onClick={() => openDetail(j.id)}
            title="Open the detail page"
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
                Price:{' '}
                <strong title={j.launched ? `${j.price.toString()} wei per token` : undefined}>
                  {j.launched ? `${formatGen(j.price)} GEN` : '—'}
                </strong>
              </span>
              <span>
                Supply:{' '}
                <strong>
                  {j.launched ? `${formatTokenCount(j.supply)} $${j.symbol || j.name}` : '—'}
                </strong>
              </span>
              <span>
                Reserve:{' '}
                <strong>{j.launched ? `${formatGen(j.reserve)} GEN` : '—'}</strong>
              </span>
            </div>
            {j.verdict.toUpperCase() === 'APPROVED' && !j.launched && (
              <p className="launch-hint">
                Approved — but not launched yet. Launching is a{' '}
                <strong>separate transaction</strong> (about 37 seconds)
                that only the joke&apos;s submitter can send — the
                submitter pays the small consensus fee. Until it lands
                this token cannot be bought or sold.
              </p>
            )}
            <div className="joke-actions">
              {j.verdict.toUpperCase() === 'APPROVED' && !j.launched && wallet && isSubmitter(wallet.address, j) && (
                <button
                  className="btn btn-primary btn-sm"
                  onClick={(e) => {
                    e.stopPropagation()
                    void launch(j)
                  }}
                  disabled={launchingId !== null}
                  title="Launch this token on the bonding curve"
                >
                  {launchingId === j.id ? 'Launching…' : '🚀 Launch token'}
                </button>
              )}
              {j.verdict.toUpperCase() === 'APPROVED' && !j.launched && wallet && !isSubmitter(wallet.address, j) && (
                <span className="muted small">Only the submitter can launch this token.</span>
              )}
              {j.launched && (
                <button
                  className="btn btn-primary btn-sm"
                  onClick={(e) => {
                    e.stopPropagation()
                    onSelect(j)
                  }}
                >
                  Trade ${j.symbol || j.name}
                </button>
              )}
              {j.verdict.toUpperCase() === 'APPROVED' && !j.launched && !wallet && (
                <span className="muted small">Connect a wallet to launch.</span>
              )}
              <span
                className="details-link"
                onClick={(e) => {
                  e.stopPropagation()
                  openDetail(j.id)
                }}
              >
                Details →
              </span>
            </div>
          </article>
        ))}
      </div>
      {loaded && totalPages > 1 && (
        <nav className="board-pagination" aria-label="Board pages">
          <button
            type="button"
            className="board-page board-page--nav board-page--first"
            onClick={() => goToPage(1)}
            disabled={page === 1}
            aria-label="First page"
          >
            «
          </button>
          <button
            type="button"
            className="board-page board-page--nav"
            onClick={() => goToPage(page - 1)}
            disabled={page === 1}
            aria-label="Previous page"
          >
            ‹
          </button>
          {pageWindow(totalPages, page).map((p, i) =>
            p === '…' ? (
              <span key={`gap-${i}`} className="board-page-ellipsis" aria-hidden="true">
                …
              </span>
            ) : (
              <button
                key={p}
                type="button"
                className={`board-page${p === page ? ' board-page--current' : ''}`}
                onClick={() => goToPage(p)}
                aria-label={`Go to page ${p}`}
                aria-current={p === page ? 'page' : undefined}
              >
                {p}
              </button>
            ),
          )}
          <button
            type="button"
            className="board-page board-page--nav"
            onClick={() => goToPage(page + 1)}
            disabled={page === totalPages}
            aria-label="Next page"
          >
            ›
          </button>
          <button
            type="button"
            className="board-page board-page--nav board-page--last"
            onClick={() => goToPage(totalPages)}
            disabled={page === totalPages}
            aria-label="Last page"
          >
            »
          </button>
        </nav>
      )}
    </section>
  )
}
