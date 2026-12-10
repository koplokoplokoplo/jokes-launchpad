/**
 * Browser-wallet discovery (EIP-6963) + Studionet network switching.
 * Pattern reused from the Ammora launchpad's lib/wallet.ts, re-pointed at
 * GenLayer Studionet (chain 61999). We deliberately do NOT use
 * `window.ethereum` alone — with several wallets installed, another wallet
 * can claim it. EIP-6963 lets the user pick.
 */
import type {
  AddEthereumChainParameter,
  Address,
  EIP1193Provider,
} from 'viem'
import { CHAIN_ID, RPC_URL, EXPLORER, STUDIO_URL } from './config'

export interface DiscoveredWallet {
  uuid: string
  name: string
  icon: string
  rdns: string
  provider: EIP1193Provider
}

interface AnnounceEvent extends Event {
  detail: {
    info: { uuid: string; name: string; icon: string; rdns: string }
    provider: EIP1193Provider
  }
}

export function discoverWallets(timeoutMs = 1200): Promise<DiscoveredWallet[]> {
  return new Promise((resolve) => {
    const found = new Map<string, DiscoveredWallet>()
    const onAnnounce = (event: Event) => {
      const e = event as AnnounceEvent
      found.set(e.detail.info.uuid, {
        uuid: e.detail.info.uuid,
        name: e.detail.info.name,
        icon: e.detail.info.icon,
        rdns: e.detail.info.rdns,
        provider: e.detail.provider,
      })
    }
    window.addEventListener('eip6963:announceProvider', onAnnounce)
    window.dispatchEvent(new Event('eip6963:requestProvider'))
    window.setTimeout(() => {
      window.removeEventListener('eip6963:announceProvider', onAnnounce)
      resolve([...found.values()])
    }, timeoutMs)
  })
}

const CHAIN_HEX = `0x${CHAIN_ID.toString(16)}`

export const STUDIONET_CHAIN_PARAMS: AddEthereumChainParameter = {
  chainId: CHAIN_HEX,
  chainName: 'GenLayer Studionet',
  nativeCurrency: { name: 'GEN Token', symbol: 'GEN', decimals: 18 },
  rpcUrls: [RPC_URL],
  blockExplorerUrls: [EXPLORER],
}

/** Add Studionet to a wallet (EIP-3085). No account access needed. */
export async function addStudionetNetwork(
  provider: EIP1193Provider,
): Promise<void> {
  await provider.request({
    method: 'wallet_addEthereumChain',
    params: [STUDIONET_CHAIN_PARAMS],
  })
}

async function ensureStudionetChain(provider: EIP1193Provider): Promise<void> {
  try {
    await provider.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: CHAIN_HEX }],
    })
  } catch (err) {
    const e = err as { code?: number }
    if (e.code === 4902) {
      await addStudionetNetwork(provider)
    } else {
      throw err
    }
  }
}

/** Request accounts from the picked wallet after switching it to Studionet. */
export async function connectBrowserWallet(
  wallet: DiscoveredWallet,
): Promise<{ address: Address; provider: EIP1193Provider }> {
  await ensureStudionetChain(wallet.provider)
  const accounts = (await wallet.provider.request({
    method: 'eth_requestAccounts',
  })) as string[]
  if (!accounts[0]) throw new Error('Wallet returned no accounts.')
  return { address: accounts[0] as Address, provider: wallet.provider }
}

/**
 * Browser-wallet persistence (the refresh bug): the connection used to live
 * only in React state, so a page refresh dropped it and Bang had to
 * reconnect. We now remember WHICH wallet was picked (rdns/uuid + the
 * address) in localStorage — never a key; the wallet still signs — and on
 * load we silently re-check `eth_accounts` on that same provider.
 * `eth_accounts` shows no popup: it only returns accounts the site is
 * already authorized for. If the wallet returns none (user disconnected
 * the site inside the wallet), we forget the entry and stay disconnected
 * — never a stale connected state.
 */
export interface StoredBrowserWallet {
  rdns: string
  uuid: string
  name: string
  address: Address
}

const BROWSER_WALLET_STORAGE = 'jokes-launchpad:browser-wallet'

export function loadStoredBrowserWallet(): StoredBrowserWallet | null {
  try {
    const raw = window.localStorage.getItem(BROWSER_WALLET_STORAGE)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<StoredBrowserWallet>
    if (
      typeof parsed.rdns !== 'string' ||
      typeof parsed.uuid !== 'string' ||
      typeof parsed.name !== 'string' ||
      typeof parsed.address !== 'string' ||
      !/^0x[0-9a-fA-F]{40}$/.test(parsed.address)
    ) {
      return null
    }
    return parsed as StoredBrowserWallet
  } catch {
    return null
  }
}

export function saveStoredBrowserWallet(w: StoredBrowserWallet): void {
  try {
    window.localStorage.setItem(BROWSER_WALLET_STORAGE, JSON.stringify(w))
  } catch {
    /* storage unavailable — connection lives in memory for this session only */
  }
}

export function clearStoredBrowserWallet(): void {
  try {
    window.localStorage.removeItem(BROWSER_WALLET_STORAGE)
  } catch {
    /* ignore */
  }
}

/**
 * Silently re-connect a previously-picked wallet: no popup, just
 * `eth_accounts`. Returns the stored address when it is still authorized,
 * otherwise the wallet's first authorized account (user switched accounts),
 * or null when the site is no longer authorized at all.
 */
export async function reconnectBrowserWallet(
  wallet: DiscoveredWallet,
  storedAddress?: Address,
): Promise<{ address: Address; provider: EIP1193Provider } | null> {
  const accounts = (await wallet.provider.request({
    method: 'eth_accounts',
  })) as string[]
  if (!accounts || accounts.length === 0) return null
  const match =
    storedAddress &&
    accounts.find((a) => a.toLowerCase() === storedAddress.toLowerCase())
  const address = (match ?? accounts[0]) as Address
  return { address, provider: wallet.provider }
}

export const FAUCET_HINT = `${STUDIO_URL} — open Studio, create a wallet, and use sim_fundAccount / the Studio faucet to fund it with test GEN.`
