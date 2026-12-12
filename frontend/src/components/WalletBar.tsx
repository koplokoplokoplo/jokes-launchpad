import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Address } from 'viem'
import { isAddress } from 'viem'
import {
  accountFromPrivateKey,
  fetchGenBalance,
  formatGen,
  formatGenShort,
  type WriteAccount,
} from '../lib/genlayer'
import { STUDIO_URL, explorerAddress } from '../lib/config'
import {
  connectBrowserWallet,
  discoverWallets,
  addStudionetNetwork,
  loadStoredBrowserWallet,
  saveStoredBrowserWallet,
  clearStoredBrowserWallet,
  reconnectBrowserWallet,
  type DiscoveredWallet,
} from '../lib/wallet'

const LOCAL_KEY_STORAGE = 'jokes-launchpad:local-key'

export interface WalletState extends WriteAccount {
  label: string
}

function loadStoredKey(): `0x${string}` | null {
  try {
    const v = window.localStorage.getItem(LOCAL_KEY_STORAGE)
    return v && /^0x[0-9a-fA-F]{64}$/.test(v) ? (v as `0x${string}`) : null
  } catch {
    return null
  }
}

/**
 * Wallet connection with two honest modes:
 *  1. Browser wallet (MetaMask / Rabby) via EIP-6963 — the wallet signs,
 *     the app never sees a key. Preferred.
 *  2. Local testnet key — the user pastes their OWN Studionet testnet
 *     private key. It is stored ONLY in this browser's localStorage,
 *     never sent anywhere except as signatures to the Studionet RPC, and
 *     can be wiped with one click. Testnet only, never a main wallet.
 * No key is ever embedded in the shipped code.
 */
export default function WalletBar({
  wallet,
  onConnect,
  onDisconnect,
}: {
  wallet: WalletState | null
  onConnect: (w: WalletState) => void
  onDisconnect: () => void
}) {
  const [discovered, setDiscovered] = useState<DiscoveredWallet[]>([])
  const [showPicker, setShowPicker] = useState(false)
  const [showLocalKey, setShowLocalKey] = useState(false)
  const [busy, setBusy] = useState(false)
  const [discovering, setDiscovering] = useState(false)
  const [error, setError] = useState('')
  const [gen, setGen] = useState<bigint | null>(null)
  const [keyInput, setKeyInput] = useState('')
  const [keyError, setKeyError] = useState('')
  const [networkMsg, setNetworkMsg] = useState('')
  const [showKey, setShowKey] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  // One unified popover for every wallet message (connect errors,
  // add-network results, the local-key form) so messages stack in one
  // place instead of floating over the page. Lifetime is consistent:
  // success/network notes auto-expire in 5 s, errors in 15 s (they
  // carry instructions worth re-reading) — and either can be dismissed
  // immediately with the ×, Escape, or a click outside. Nothing sits
  // on the page forever with no way to close it.
  const networkMsgTimer = useRef<number | null>(null)
  const errorTimer = useRef<number | null>(null)
  const clearTimer = (t: { current: number | null }) => {
    if (t.current !== null) {
      window.clearTimeout(t.current)
      t.current = null
    }
  }
  const flashNetworkMsg = (msg: string, ms = 5000) => {
    clearTimer(networkMsgTimer)
    setNetworkMsg(msg)
    networkMsgTimer.current = window.setTimeout(() => setNetworkMsg(''), ms)
  }
  const flashError = (msg: string) => {
    clearTimer(errorTimer)
    setError(msg)
    if (msg) errorTimer.current = window.setTimeout(() => setError(''), 15_000)
  }
  const closePopover = () => {
    clearTimer(networkMsgTimer)
    clearTimer(errorTimer)
    setError('')
    setNetworkMsg('')
    setKeyError('')
    setKeyInput('')
    setShowKey(false)
    setShowLocalKey(false)
  }
  useEffect(
    () => () => {
      clearTimer(networkMsgTimer)
      clearTimer(errorTimer)
    },
    [],
  )

  // Escape / click-outside closes the popover (messages + local-key
  // form). Clicks inside the wallet cluster (Connect, the icon
  // buttons) are not "outside" — they toggle their own panels.
  const popoverOpen = showLocalKey || error !== '' || networkMsg !== ''
  useEffect(() => {
    if (!popoverOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closePopover()
    }
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        closePopover()
      }
    }
    window.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onDown)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.removeEventListener('mousedown', onDown)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [popoverOpen])

  // The Portfolio page's Connect CTA asks us to open the picker.
  const openPickerRef = useRef<() => Promise<void>>(async () => {})
  useEffect(() => {
    const onConnectRequest = () => void openPickerRef.current()
    window.addEventListener('jokes:connect-wallet', onConnectRequest)
    return () => window.removeEventListener('jokes:connect-wallet', onConnectRequest)
  }, [])

  useEffect(() => {
    if (!wallet) {
      setGen(null)
      return
    }
    let cancelled = false
    const load = async () => {
      try {
        const b = await fetchGenBalance(wallet.address)
        if (!cancelled) setGen(b)
      } catch {
        /* balance is best-effort */
      }
    }
    void load()
    const t = window.setInterval(() => void load(), 30_000)
    window.addEventListener('jokes:refresh-balances', () => void load())
    return () => {
      cancelled = true
      window.clearInterval(t)
    }
  }, [wallet])

  // Restore a previous connection on load. Browser wallet first: the
  // stored pick is re-checked silently via eth_accounts (no popup) and
  // re-hydrated into the exact same state a manual connect produces. If
  // the wallet no longer authorizes the site, the entry is forgotten and
  // we stay disconnected — never a stale connected state. Then fall back
  // to a stored local key (user opted in previously).
  useEffect(() => {
    if (wallet) return
    let cancelled = false
    const restore = async () => {
      const storedBrowser = loadStoredBrowserWallet()
      if (storedBrowser) {
        try {
          const found = await discoverWallets()
          const match =
            found.find((d) => d.rdns === storedBrowser.rdns) ??
            found.find((d) => d.uuid === storedBrowser.uuid)
          if (match && !cancelled) {
            const reconnected = await reconnectBrowserWallet(
              match,
              storedBrowser.address,
            )
            if (reconnected && !cancelled) {
              onConnect({
                account: reconnected.address,
                provider: reconnected.provider,
                address: reconnected.address,
                mode: 'browser',
                label: match.name,
              })
              // Keep the stored entry fresh (wallet may have switched accounts).
              saveStoredBrowserWallet({
                rdns: match.rdns,
                uuid: match.uuid,
                name: match.name,
                address: reconnected.address,
              })
              return
            }
          }
        } catch {
          /* fall through to the local-key restore below */
        }
        // Wallet gone or no longer authorized: forget it.
        clearStoredBrowserWallet()
      }
      if (cancelled) return
      const stored = loadStoredKey()
      if (!stored) return
      try {
        const account = accountFromPrivateKey(stored)
        onConnect({
          account,
          address: account.address,
          mode: 'localkey',
          label: 'Local testnet key',
        })
      } catch {
        window.localStorage.removeItem(LOCAL_KEY_STORAGE)
      }
    }
    void restore()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Escape closes the wallet picker modal.
  useEffect(() => {
    if (!showPicker) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowPicker(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [showPicker])

  const openPicker = async () => {
    flashError('')
    setNetworkMsg('')
    // The picker and the local-key panel are two ways to connect — never
    // both at once.
    setShowLocalKey(false)
    // Discovery gets its own flag: while it runs, the other buttons
    // (notably "Add Studionet to wallet") stay usable. And the picker
    // only opens when a wallet was actually found — with no wallet the
    // old code left an empty dialog with just a Cancel button floating
    // on screen; now the plain-language error below is all that shows.
    setDiscovering(true)
    const found = await discoverWallets()
    setDiscovered(found)
    setDiscovering(false)
    if (found.length === 0) {
      flashError(
        'No browser wallet found. Install MetaMask or Rabby, then reload — or use the testnet-key option (key icon) in the header.',
      )
      return
    }
    setShowPicker(true)
  }

  openPickerRef.current = openPicker

  const pick = async (w: DiscoveredWallet) => {
    setBusy(true)
    flashError('')
    try {
      const connected = await connectBrowserWallet(w)
      setShowPicker(false)
      // Remember the pick so a refresh restores it (see the mount effect).
      saveStoredBrowserWallet({
        rdns: w.rdns,
        uuid: w.uuid,
        name: w.name,
        address: connected.address,
      })
      onConnect({
        account: connected.address,
        provider: connected.provider,
        address: connected.address,
        mode: 'browser',
        label: w.name,
      })
    } catch (e) {
      flashError(e instanceof Error ? e.message : 'Connection failed.')
    } finally {
      setBusy(false)
    }
  }

  const addNetwork = async () => {
    clearTimer(networkMsgTimer)
    setNetworkMsg('')
    flashError('')
    setBusy(true)
    try {
      const found = await discoverWallets()
      if (found.length === 0) {
        flashNetworkMsg('No wallet found — add Studionet manually (chain 61999, RPC https://studio.genlayer.com/api).', 10000)
        return
      }
      await addStudionetNetwork(found[0].provider)
      flashNetworkMsg(`Studionet added to ${found[0].name}. You can now connect.`)
    } catch (e) {
      flashNetworkMsg(e instanceof Error ? e.message : 'Could not add the network.', 10000)
    } finally {
      setBusy(false)
    }
  }

  const connectLocalKey = () => {
    setKeyError('')
    const key = keyInput.trim()
    if (!key) {
      setKeyError('Paste a testnet private key first (0x followed by 64 hex characters).')
      return
    }
    if (!key.startsWith('0x')) {
      setKeyError('The key must start with 0x, followed by 64 hex characters.')
      return
    }
    if (key.length !== 66) {
      setKeyError(`That is ${key.length - 2} characters after 0x — a private key has exactly 64 hex characters.`)
      return
    }
    if (!/^0x[0-9a-fA-F]{64}$/.test(key)) {
      setKeyError('The key contains non-hex characters — only 0–9 and a–f are allowed after 0x.')
      return
    }
    try {
      const account = accountFromPrivateKey(key as `0x${string}`)
      try {
        window.localStorage.setItem(LOCAL_KEY_STORAGE, key)
      } catch {
        /* storage unavailable — key lives in memory for this session only */
      }
      setKeyInput('')
      setShowLocalKey(false)
      onConnect({
        account,
        address: account.address,
        mode: 'localkey',
        label: 'Local testnet key',
      })
    } catch (e) {
      setKeyError(e instanceof Error ? e.message : 'Invalid key.')
    }
  }

  const disconnectLocalKey = () => {
    try {
      window.localStorage.removeItem(LOCAL_KEY_STORAGE)
    } catch {
      /* ignore */
    }
    onDisconnect()
  }

  const disconnectBrowser = () => {
    // Forget the pick so a refresh does not silently reconnect a wallet
    // the user deliberately disconnected.
    clearStoredBrowserWallet()
    onDisconnect()
  }

  if (wallet) {
    return (
      <div className="walletbar walletbar--connected">
        <span className="wallet-chip" title={wallet.address}>
          <span className="wallet-dot" />
          {wallet.address.slice(0, 6)}…{wallet.address.slice(-4)}
        </span>
        <span
          className="wallet-balance"
          title={gen === null ? 'GEN balance on Studionet' : `${formatGen(gen)} GEN on Studionet`}
        >
          {gen === null ? '…' : `${formatGenShort(gen)} GEN`}
        </span>
        <a
          className="wallet-link"
          href={explorerAddress(wallet.address)}
          target="_blank"
          rel="noreferrer"
          aria-label="View on explorer"
          title="View on explorer"
        >
          <svg
            viewBox="0 0 24 24"
            width="15"
            height="15"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
            <polyline points="15 3 21 3 21 9" />
            <line x1="10" y1="14" x2="21" y2="3" />
          </svg>
        </a>
        <button
          className="btn btn-ghost btn-sm"
          onClick={() => (wallet.mode === 'localkey' ? disconnectLocalKey() : disconnectBrowser())}
        >
          Disconnect{wallet.mode === 'localkey' ? ' + forget key' : ''}
        </button>
      </div>
    )
  }

  return (
    <div className="walletbar walletbar--connect" ref={rootRef}>
      <button className="btn btn-primary btn-sm" onClick={openPicker} disabled={discovering || busy}>
        {discovering ? 'Looking for wallets…' : busy ? 'Working…' : 'Connect wallet'}
      </button>
      <div className="wallet-minis">
        <button
          type="button"
          className="wallet-icon-btn"
          onClick={addNetwork}
          disabled={busy}
          aria-label="Add Studionet to wallet"
        >
          <svg
            viewBox="0 0 24 24"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="10" />
            <line x1="12" y1="8" x2="12" y2="16" />
            <line x1="8" y1="12" x2="16" y2="12" />
          </svg>
          <span className="wallet-tip" aria-hidden="true">
            Add Studionet to wallet
          </span>
        </button>
        <a
          className="wallet-icon-btn"
          href={STUDIO_URL}
          target="_blank"
          rel="noreferrer"
          aria-label="Get test GEN in GenLayer Studio"
        >
          <svg
            viewBox="0 0 24 24"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z" />
          </svg>
          <span className="wallet-tip" aria-hidden="true">
            Get test GEN in GenLayer Studio
          </span>
        </a>
        <button
          type="button"
          className="wallet-icon-btn"
          onClick={() => {
            setShowPicker(false)
            if (showLocalKey) closePopover()
            else {
              flashError('')
              setNetworkMsg('')
              setShowLocalKey(true)
            }
          }}
          aria-label={showLocalKey ? 'Hide local-key connect' : 'Or connect with a testnet key'}
          aria-expanded={showLocalKey}
        >
          <svg
            viewBox="0 0 24 24"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4" />
          </svg>
          <span className="wallet-tip" aria-hidden="true">
            {showLocalKey ? 'Hide local-key connect' : 'Or connect with a testnet key'}
          </span>
        </button>
      </div>
      {showPicker &&
        createPortal(
          <div className="modal-backdrop" onClick={() => setShowPicker(false)}>
            <div
              className="modal"
              role="dialog"
              aria-modal="true"
              aria-label="Choose a wallet"
              onClick={(e) => e.stopPropagation()}
            >
              <h3 className="modal-title">Choose a wallet</h3>
              <p className="muted small">
                Pick a browser wallet to connect on Studionet.
              </p>
              {discovered.map((w) => (
                <button
                  key={w.uuid}
                  className="wallet-pick"
                  onClick={() => void pick(w)}
                  disabled={busy}
                >
                  {w.icon && <img src={w.icon} alt="" width={20} height={20} />}
                  {w.name}
                </button>
              ))}
              <button
                className="btn btn-ghost btn-sm"
                onClick={() => setShowPicker(false)}
              >
                Cancel
              </button>
            </div>
          </div>,
          document.body,
        )}
      {(showLocalKey || error || networkMsg) && (
        <div className="wallet-popover" role="dialog" aria-label="Wallet">
          <div className="wallet-popover-head">
            <strong>{showLocalKey ? 'Connect with a testnet key' : 'Wallet'}</strong>
            <button
              type="button"
              className="tx-dismiss"
              onClick={closePopover}
              aria-label="Close wallet panel"
            >
              ×
            </button>
          </div>
          {error && <p className="field-error">{error}</p>}
          {networkMsg && <p className="muted">{networkMsg}</p>}
          {(error || networkMsg) && !showLocalKey && (
            <p className="muted small wallet-popover-hint">
              The header icons, left to right: <strong>⊕</strong> add Studionet
              to your wallet, <strong>💧</strong> get free test GEN in GenLayer
              Studio, <strong>🔑</strong> connect with a testnet key instead.
            </p>
          )}
          {showLocalKey && (
            <div className="localkey-box">
              <p className="warn">
                <strong>Testnet only.</strong> Paste your OWN GenLayer Studionet
                testnet private key. It is stored ONLY in this browser's
                localStorage and never sent anywhere — only the transaction
                signatures it produces go to the Studionet RPC. Never paste a
                mainnet key or a key that holds real funds. Get a free test
                wallet in{' '}
                <a href={STUDIO_URL} target="_blank" rel="noreferrer">
                  GenLayer Studio
                </a>{' '}
                and fund it with test GEN there.
              </p>
              <div className="localkey-row">
                <input
                  type={showKey ? 'text' : 'password'}
                  value={keyInput}
                  onChange={(e) => setKeyInput(e.target.value)}
                  placeholder="0x… (64 hex characters)"
                  aria-label="Studionet testnet private key"
                  autoComplete="off"
                  spellCheck={false}
                />
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setShowKey(!showKey)}
                  aria-label={showKey ? 'Hide the key' : 'Show the key'}
                >
                  {showKey ? 'Hide' : 'Show'}
                </button>
                <button className="btn btn-primary btn-sm" onClick={connectLocalKey}>
                  Connect key
                </button>
              </div>
              {keyError && <p className="field-error">{keyError}</p>}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export { isAddress }
export type { Address }
