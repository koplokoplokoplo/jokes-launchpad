/**
 * Single source of truth for chain + contract config.
 * The deployed contract address arrives as a one-line change:
 * set VITE_CONTRACT_ADDRESS in .env (or in the Vercel project settings).
 */
export const CHAIN_ID = Number(import.meta.env.VITE_CHAIN_ID ?? 61999)
export const RPC_URL = 'https://studio.genlayer.com/api'
export const EXPLORER = 'https://explorer-studio.genlayer.com'
export const STUDIO_URL = 'https://studio.genlayer.com'

export const CONTRACT_ADDRESS = (
  import.meta.env.VITE_CONTRACT_ADDRESS as string | undefined
)?.trim() as `0x${string}` | undefined

export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000' as const

/** True once a real contract address is configured. */
export const CONTRACT_CONFIGURED =
  !!CONTRACT_ADDRESS &&
  CONTRACT_ADDRESS !== ZERO_ADDRESS &&
  /^0x[0-9a-fA-F]{40}$/.test(CONTRACT_ADDRESS)

export function explorerTx(hash: string): string {
  return `${EXPLORER}/tx/${hash}`
}
export function explorerAddress(address: string): string {
  return `${EXPLORER}/address/${address}`
}

/** GEN and the joke tokens are both treated as 18-decimal units. */
export const GEN_DECIMALS = 18
