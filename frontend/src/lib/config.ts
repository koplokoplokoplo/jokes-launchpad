/**
 * Single source of truth for chain + contract config.
 *
 * A fresh clone runs against the live v2 contract by default;
 * set VITE_CONTRACT_ADDRESS in .env (or the Vercel project settings)
 * to point at a different deployment. An unset, zero, or malformed
 * value falls back to the default below.
 */
export const CHAIN_ID = Number(import.meta.env.VITE_CHAIN_ID ?? 61999)
export const RPC_URL = 'https://studio.genlayer.com/api'
export const EXPLORER = 'https://explorer-studio.genlayer.com'
export const STUDIO_URL = 'https://studio.genlayer.com'

/** Live v2 contract on GenLayer Studionet (see README "Deployments"). */
const DEFAULT_CONTRACT_ADDRESS =
  '0x13625C466e5a7A33d5152Ceb51ffDB63fB985AB3' as const
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000'

const envAddress = (
  import.meta.env.VITE_CONTRACT_ADDRESS as string | undefined
)?.trim()

export const CONTRACT_ADDRESS: `0x${string}` =
  envAddress &&
  envAddress !== ZERO_ADDRESS &&
  /^0x[0-9a-fA-F]{40}$/.test(envAddress)
    ? (envAddress as `0x${string}`)
    : DEFAULT_CONTRACT_ADDRESS

export function explorerTx(hash: string): string {
  return `${EXPLORER}/tx/${hash}`
}
export function explorerAddress(address: string): string {
  return `${EXPLORER}/address/${address}`
}

/** GEN and the joke tokens are both treated as 18-decimal units. */
export const GEN_DECIMALS = 18
