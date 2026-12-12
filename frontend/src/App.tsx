import { useEffect, useState } from 'react'
import WalletBar, { type WalletState } from './components/WalletBar'
import SubmitJoke from './components/SubmitJoke'
import JokeBoard from './components/JokeBoard'
import JokeDetail from './components/JokeDetail'
import RescueV1 from './components/RescueV1'
import Faq from './components/Faq'
import TradePanel from './components/TradePanel'
import Portfolio from './components/Portfolio'
import type { Joke } from './lib/genlayer'
import { CHAIN_ID, CONTRACT_ADDRESS, CONTRACT_CONFIGURED, STUDIO_URL, explorerAddress } from './lib/config'
import { navigate, useRoute, type Route } from './lib/router'
import './App.css'

const THEME_KEY = 'jokes-launchpad:theme'

function getInitialTheme(): 'light' | 'dark' {
  // The pre-paint script in index.html already set dataset.theme from
  // the same source, so this just reads it back — no flash, no mismatch.
  const d = document.documentElement.dataset.theme
  if (d === 'light' || d === 'dark') return d
  try {
    const stored = window.localStorage.getItem(THEME_KEY)
    if (stored === 'light' || stored === 'dark') return stored
  } catch {
    /* ignore */
  }
  return window.matchMedia('(prefers-color-scheme: light)').matches
    ? 'light'
    : 'dark'
}

/** Dark / Light toggle. Dark is the default; the choice persists. */
function ThemeToggle() {
  const [theme, setTheme] = useState<'light' | 'dark'>(getInitialTheme)
  const toggle = () => {
    const next = theme === 'dark' ? 'light' : 'dark'
    setTheme(next)
    document.documentElement.dataset.theme = next
    try {
      window.localStorage.setItem(THEME_KEY, next)
    } catch {
      /* ignore */
    }
    const m = document.querySelector('meta[name="theme-color"]')
    if (m) m.setAttribute('content', next === 'light' ? '#f7f7f4' : '#0a0a0b')
  }
  return (
    <button
      className="btn btn-ghost btn-sm"
      onClick={toggle}
      aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
      title={theme === 'dark' ? 'Light mode' : 'Dark mode'}
      type="button"
    >
      {theme === 'dark' ? '☀️ Light' : '🌙 Dark'}
    </button>
  )
}

function CopyButton({ text, label }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      // Clipboard API unavailable (old browser / non-secure context):
      // fall back to selecting via a temporary textarea.
      const ta = document.createElement('textarea')
      ta.value = text
      document.body.appendChild(ta)
      ta.select()
      document.execCommand('copy')
      document.body.removeChild(ta)
    }
    setCopied(true)
    window.setTimeout(() => setCopied(false), 2000)
  }
  return (
    <button className="btn btn-ghost btn-sm copy-btn" onClick={() => void copy()} type="button">
      {copied ? 'Copied ✓' : (label ?? 'Copy')}
    </button>
  )
}

/**
 * The nav is one button per page now (Board / Submit a joke / Trade /
 * FAQ) — each is its own route, so the app never scrolls a long page.
 * Clicks navigate client-side (pushState, no reload); modifier clicks
 * and middle-clicks keep the browser's default (open in a new tab).
 * The current page is highlighted.
 */
/**
 * Client-side link to a route: plain left-click navigates without a
 * reload; modifier clicks and middle-clicks keep the browser default
 * (open in a new tab). Same-page clicks are a no-op.
 */
function goTo(to: string) {
  return (e: React.MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
    e.preventDefault()
    if (window.location.pathname + window.location.hash !== to) navigate(to)
  }
}

function TopNav({ route }: { route: Route }) {
  const items: { to: string; name: Route['name']; label: string }[] = [
    { to: '/', name: 'home', label: 'Board' },
    { to: '/submit', name: 'submit', label: 'Submit' },
    { to: '/trade', name: 'trade', label: 'Trade' },
    { to: '/portfolio', name: 'portfolio', label: 'Portfolio' },
    { to: '/faq', name: 'faq', label: 'FAQ' },
  ]
  return (
    <nav className="topnav">
      {items.map((it) => (
        <a
          key={it.to}
          href={it.to}
          className={route.name === it.name ? 'active' : undefined}
          aria-current={route.name === it.name ? 'page' : undefined}
          onClick={goTo(it.to)}
        >
          {it.label}
        </a>
      ))}
    </nav>
  )
}

function NotFound() {
  return (
    <main>
      <section className="panel not-found">
        <p className="big-emoji">😂</p>
        <h1>That page doesn&apos;t exist.</h1>
        <p className="muted">
          There&apos;s no joke at this address. The board, the submit form,
          trading, your portfolio and the FAQ are separate pages — start at
          the board.
        </p>
        <p>
          <a className="btn btn-primary" href="/#board" onClick={goTo('/#board')}>
            Back to the board
          </a>{' '}
          <a className="btn btn-ghost" href="/portfolio" onClick={goTo('/portfolio')}>
            Portfolio
          </a>{' '}
          <a className="btn btn-ghost" href="/faq" onClick={goTo('/faq')}>
            FAQ
          </a>
        </p>
      </section>
    </main>
  )
}

function Header({
  route,
  wallet,
  setWallet,
}: {
  route: Route
  wallet: WalletState | null
  setWallet: (w: WalletState | null) => void
}) {
  return (
    <header className="topbar">
      <div className="brand">
        <img className="brand-mark" src="/logo.png" alt="" width={40} height={40} />
        <span className="brand-name">Jokes Launchpad</span>
      </div>
      <TopNav route={route} />
      <ThemeToggle />
      <WalletBar
        wallet={wallet}
        onConnect={setWallet}
        onDisconnect={() => setWallet(null)}
      />
    </header>
  )
}

function Footer() {
  return (
    <footer className="footer">
      <p>
        Jokes Launchpad · GenLayer Studionet (chain {CHAIN_ID}) ·{' '}
        <a href={STUDIO_URL} target="_blank" rel="noreferrer">
          GenLayer Studio
        </a>{' '}
        ·{' '}
        <a href="https://docs.genlayer.com" target="_blank" rel="noreferrer">
          GenLayer docs
        </a>
        {' · '}
        <a
          href="https://github.com/koplokoplokoplo/jokes-launchpad"
          target="_blank"
          rel="noreferrer"
        >
          Source code
        </a>
      </p>
    </footer>
  )
}

export default function App() {
  const [wallet, setWallet] = useState<WalletState | null>(null)
  const [selected, setSelected] = useState<Joke | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  const route = useRoute()

  const bump = () => setRefreshKey((k) => k + 1)

  // Per-page tab titles. JokeDetail refines the joke route's title
  // with the token symbol once it loads.
  useEffect(() => {
    const titles: Record<Route['name'], string> = {
      home: 'Jokes Launchpad — tell a joke, launch a token',
      submit: 'Submit a joke — Jokes Launchpad',
      trade: 'Trade — Jokes Launchpad',
      portfolio: 'Your portfolio — Jokes Launchpad',
      faq: 'FAQ — Jokes Launchpad',
      joke: 'Joke — Jokes Launchpad',
      'rescue-v1': 'Rescue v1 tokens — Jokes Launchpad',
      'not-found': 'Page not found — Jokes Launchpad',
    }
    document.title = titles[route.name]
  }, [route])

  // One button, one page: Board / Submit / Trade / FAQ are routes now,
  // not anchors on a long page. On a route change, scroll to the top.
  // Legacy hashes: /#submit, /#trade, /#faq redirect to their routes;
  // /#board is a real, shareable anchor — the hash is RETAINED and the
  // page lands scrolled at the board (unless JokeBoard is restoring a
  // saved filter/scroll view from a detail-page trip, which wins).
  useEffect(() => {
    const handleHash = () => {
      const hash = window.location.hash.replace(/^#/, '')
      if (window.location.pathname !== '/') return false
      if (hash === 'submit' || hash === 'trade' || hash === 'faq') {
        navigate(`/${hash}`)
        return true
      }
      if (hash === 'board') {
        let restoring = false
        try {
          restoring =
            window.sessionStorage.getItem('jokes-launchpad:board-restore') === '1'
        } catch {
          /* ignore */
        }
        if (!restoring) {
          // The board section mounts with the page; retry briefly in
          // case this runs before first paint settles.
          let tries = 0
          const scroll = () => {
            const el = document.getElementById('board')
            if (el) el.scrollIntoView()
            else if (tries++ < 10) window.setTimeout(scroll, 50)
          }
          scroll()
        }
        return true
      }
      return false
    }
    if (!handleHash()) window.scrollTo(0, 0)
    // Same-page hash navigation (e.g. clicking a /#board link while
    // already on /) fires hashchange without a route change.
    const onHashChange = () => {
      handleHash()
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
    // The route object is memoized (see lib/router.ts), so this runs
    // only on a real path change — not on every re-render.
  }, [route])

  // Selecting a token on a detail page moves to THAT token's detail
  // page; on the home page it just arms the trade panel.
  const handleSelectJoke = (j: Joke) => {
    setSelected(j)
    if (route.name === 'joke' && route.id !== j.id) {
      navigate(`/joke/${j.id}`)
    }
  }

  // Single-page app: any path other than /, /submit, /trade, /faq,
  // /joke/:id and /rescue-v1 is a dead link, not a route.
  // (vercel.json rewrites unknown paths to index.html so this renders
  // instead of Vercel's bare 404.)
  if (route.name === 'not-found') {
    return (
      <div className="app">
        <Header route={route} wallet={wallet} setWallet={setWallet} />
        <NotFound />
        <Footer />
      </div>
    )
  }

  // One-off page that sells the 50,000 $GASLIT stranded on the v1
  // contract. It talks only to v1; the board below runs on v2.
  if (route.name === 'rescue-v1') {
    return (
      <div className="app">
        <Header route={route} wallet={wallet} setWallet={setWallet} />

        <RescueV1 wallet={wallet} />

        <Footer />
      </div>
    )
  }

  if (route.name === 'joke') {
    return (
      <div className="app">
        <Header route={route} wallet={wallet} setWallet={setWallet} />

        <JokeDetail
          key={route.id}
          id={route.id}
          wallet={wallet}
          onSelectJoke={handleSelectJoke}
          onTraded={bump}
        />

        <Footer />
      </div>
    )
  }

  return (
    <div className="app">
      <Header route={route} wallet={wallet} setWallet={setWallet} />

      <div className="slim-banner" role="note">
        <span className="slim-banner-item slim-banner-item--warn">
          <strong>Testnet only.</strong> Studionet GEN and joke tokens have no
          real-world value — test wallet only, never your main wallet.
        </span>
      </div>

      <main>
        {route.name === 'home' && (
          <>
            <section className="hero">
              <div className="hero-copy">
                <p className="hero-eyebrow">GenLayer Studionet · Intelligent Contract</p>
                <h1>
                  Tell a joke.
                  <br />
                  <span className="hero-grad">If the AI laughs, it launches.</span>
                </h1>
                <p className="hero-sub">
                  Submit a joke and a token name. An LLM judge running inside the
                  GenLayer contract scores it on-chain, in the same transaction:
                  Funny ≥ 7/10, Originality ≥ 5/10, and Appropriate: Yes — all
                  three required. Pass and your joke gets a token on a bonding
                  curve. Bomb, and it stays a joke.
                </p>
                <div className="hero-actions">
                  <a className="btn btn-primary" href="/submit" onClick={goTo('/submit')}>
                    Submit a joke
                  </a>
                  <a
                    className="btn btn-ghost"
                    href="/#board"
                    onClick={(e) => {
                      e.preventDefault()
                      // Keep the hash in the URL so the board link is
                      // shareable, then scroll to it.
                      window.history.pushState(null, '', '/#board')
                      document.getElementById('board')?.scrollIntoView({ behavior: 'smooth' })
                    }}
                  >
                    See the board
                  </a>
                </div>
                <ol className="hero-steps">
                  <li>
                    <strong>1 · Joke</strong> — you submit text + token name/symbol.
                  </li>
                  <li>
                    <strong>2 · Judge</strong> — the on-chain LLM scores it 0–10 and
                    gives a verdict + reason.
                  </li>
                  <li>
                    <strong>3 · Launch</strong> — APPROVED jokes need a separate
                    launch transaction (~37 sec) that anyone can send; the
                    sender pays the small consensus fee. Then anyone can buy
                    and sell on the curve.
                  </li>
                </ol>
              </div>
              <aside className="hero-featured" aria-label="How the judge works">
                <p className="hero-feat-eyebrow">The on-chain judge</p>
                <div className="judge-explainer">
                  <div className="judge-row">
                    <span>😂 Funny</span>
                    <strong>≥ 7 / 10</strong>
                  </div>
                  <div className="judge-row">
                    <span>💡 Originality</span>
                    <strong>≥ 5 / 10</strong>
                  </div>
                  <div className="judge-row">
                    <span>🛡️ Appropriate</span>
                    <strong>Yes</strong>
                  </div>
                  <p className="muted">
                    The verdict lives on-chain with the joke — not in a backend
                    database. Anyone can re-read it from the contract.
                  </p>
                  <p className="muted">
                    {CONTRACT_CONFIGURED ? (
                      <>
                        Contract:{' '}
                        <a href={explorerAddress(CONTRACT_ADDRESS!)} target="_blank" rel="noreferrer">
                          {CONTRACT_ADDRESS!.slice(0, 10)}…{CONTRACT_ADDRESS!.slice(-8)}
                        </a>{' '}
                        <CopyButton text={CONTRACT_ADDRESS!} label="Copy address" />
                      </>
                    ) : (
                      'Contract address pending — the board lights up once it is deployed.'
                    )}
                  </p>
                </div>
              </aside>
            </section>

            <JokeBoard
              wallet={wallet}
              selectedId={selected?.id ?? null}
              onSelect={(j) => {
                handleSelectJoke(j)
                navigate('/trade')
              }}
              refreshKey={refreshKey}
              onLaunched={bump}
            />
          </>
        )}
        {route.name === 'submit' && (
          <SubmitJoke wallet={wallet} onSubmitted={() => bump()} />
        )}
        {route.name === 'trade' && (
          <TradePanel wallet={wallet} joke={selected} onTraded={bump} onSelectJoke={handleSelectJoke} />
        )}
        {route.name === 'portfolio' && (
          <Portfolio wallet={wallet} refreshKey={refreshKey} onSelectJoke={handleSelectJoke} />
        )}
        {route.name === 'faq' && <Faq />}
      </main>

      <Footer />
    </div>
  )
}
