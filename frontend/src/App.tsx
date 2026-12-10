import { useState } from 'react'
import WalletBar, { type WalletState } from './components/WalletBar'
import SubmitJoke from './components/SubmitJoke'
import JokeBoard from './components/JokeBoard'
import TradePanel from './components/TradePanel'
import type { Joke } from './lib/genlayer'
import { CHAIN_ID, CONTRACT_ADDRESS, CONTRACT_CONFIGURED, STUDIO_URL, explorerAddress } from './lib/config'
import './App.css'

export default function App() {
  const [wallet, setWallet] = useState<WalletState | null>(null)
  const [selected, setSelected] = useState<Joke | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)

  const bump = () => setRefreshKey((k) => k + 1)

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">😂</span>
          <span className="brand-name">Jokes Launchpad</span>
          <span className="chain-badge">Studionet · {CHAIN_ID}</span>
        </div>
        <nav className="topnav">
          <a href="#board">Board</a>
          <a href="#submit">Submit a joke</a>
          <a href="#trade">Trade</a>
        </nav>
        <WalletBar
          wallet={wallet}
          onConnect={setWallet}
          onDisconnect={() => setWallet(null)}
        />
      </header>

      <div className="slim-banner" role="note">
        <span className="slim-banner-item slim-banner-item--warn">
          <strong>Testnet only.</strong> Studionet GEN and joke tokens have no
          real-world value — test wallet only, never your main wallet.
        </span>
        <span className="slim-banner-item">
          <strong>Funny, or it doesn't launch.</strong> Every token passed an
          on-chain LLM funny-check before it could launch.
        </span>
      </div>

      <main>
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
              GenLayer contract scores it for funniness, originality, and
              appropriateness — on-chain, in the same transaction. Score well
              and your joke gets a token on a bonding curve. Bomb, and it
              stays a joke.
            </p>
            <div className="hero-actions">
              <a className="btn btn-primary" href="#submit">
                Submit a joke
              </a>
              <a className="btn btn-ghost" href="#board">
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
                <strong>3 · Launch</strong> — APPROVED jokes launch a token; anyone
                can buy and sell on the curve.
              </li>
            </ol>
          </div>
          <aside className="hero-featured" aria-label="How the judge works">
            <p className="hero-feat-eyebrow">The on-chain judge</p>
            <div className="judge-explainer">
              <div className="judge-row">
                <span>😂 Funniness</span>
                <strong>0–10</strong>
              </div>
              <div className="judge-row">
                <span>💡 Originality</span>
                <strong>0–10</strong>
              </div>
              <div className="judge-row">
                <span>🛡️ Appropriateness</span>
                <strong>pass / fail</strong>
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
                    </a>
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
            setSelected(j)
            document.getElementById('trade')?.scrollIntoView({ behavior: 'smooth' })
          }}
          refreshKey={refreshKey}
          onLaunched={bump}
        />
        <SubmitJoke wallet={wallet} onSubmitted={() => bump()} />
        <TradePanel wallet={wallet} joke={selected} onTraded={bump} />
      </main>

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
        </p>
        <p className="muted">
          {CONTRACT_CONFIGURED ? (
            <>
              Contract{' '}
              <a href={explorerAddress(CONTRACT_ADDRESS!)} target="_blank" rel="noreferrer">
                {CONTRACT_ADDRESS}
              </a>
            </>
          ) : (
            'Contract not deployed yet — set VITE_CONTRACT_ADDRESS to wire it in.'
          )}
        </p>
      </footer>
    </div>
  )
}
