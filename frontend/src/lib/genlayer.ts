/**
 * GenLayer client + contract access for the Jokes Launchpad.
 *
 * Verified against genlayer-js 2.2.0 (installed) and the proven fee route
 * used by this workspace's GenLayer scripts (~/workspace/genlayer/
 * send_consensus_studionet.mjs): writeContract does NOT auto-estimate fees
 * — a zero fee reverts with FeeValueMustBeNonZero — so every write first
 * estimates fees (estimateTransactionFeesForWrite, falling back to
 * estimateTransactionFees({ numOfInitialValidators: 3 })) and passes the
 * preset in. Consensus txs take time: after the receipt we keep polling
 * the contract state until the change is actually readable (receipt-pinned
 * polling, same idea as the Ammora launchpad's settle polling for a slow
 * indexer — GenLayer reads can lag the receipt by minutes while validators
 * finalize).
 *
 * Contract interface (see repo README / contract/):
 *   submit_joke(joke_text, token_name, token_symbol) -> int (joke id)
 *   get_joke(joke_id) -> JSON string (parsed in read() below)
 *   get_jokes() -> JSON array string   (fallback: get_joke_count() + get_joke(i))
 *   launch_token(joke_id)
 *   buy(joke_id)                  — payable, GEN travels as tx value
 *   sell(joke_id, token_amount)   — token_amount in token base units
 *   get_token(joke_id) -> JSON string (price, supply, reserve, launched)
 *   get_balance(user, joke_id) -> int
 *
 * Two genlayer-js gotchas, both fixed here and documented in CONTRACT.md:
 *   1. Views return JSON *strings*, not dicts — read() JSON.parses them.
 *   2. Address args must be CalldataAddress instances (20 bytes); a plain
 *      "0x..." string is encoded as a string and never equals a stored
 *      Address (get_balance silently read 0 for a real 500-token balance).
 *
 * Read results come back as decoded GenVM values: dicts are plain objects,
 * ints may be bigint / number / numeric string depending on the path, so
 * every field goes through the normalizers below. List/getter method names
 * are probed at runtime — whichever of get_jokes / get_joke_count exists
 * is used — so a small interface drift does not brick the board.
 */
import { createAccount, createClient } from 'genlayer-js'
import { studionet } from 'genlayer-js/chains'
// CalldataAddress IS exported from the official `genlayer-js/types`
// subpath (the internal chunk path genlayer-js/dist/chunk-KBLQL6W3.js is
// the fallback for plain node scripts — see scripts/call.mjs).
import { CalldataAddress } from 'genlayer-js/types'
import type { Account, Address } from 'viem'
import { formatUnits, hexToBytes, parseUnits } from 'viem'
import {
  CHAIN_ID,
  CONTRACT_ADDRESS,
  CONTRACT_CONFIGURED,
  GEN_DECIMALS,
} from './config'

export type { Address }

export interface Joke {
  id: number
  text: string
  name: string
  symbol: string
  funniness: number | null
  originality: number | null
  appropriateness: boolean | null
  verdict: 'APPROVED' | 'REJECTED' | 'PENDING' | string
  reason: string
  launched: boolean
  supply: bigint
  price: bigint
}

export interface TokenInfo {
  price: bigint
  supply: bigint
  reserve: bigint
  launched: boolean
}

export const ZERO_JOKE: Joke = {
  id: -1,
  text: '',
  name: '',
  symbol: '',
  funniness: null,
  originality: null,
  appropriateness: null,
  verdict: 'PENDING',
  reason: '',
  launched: false,
  supply: 0n,
  price: 0n,
}

// ---------------------------------------------------------------------------
// Clients
// ---------------------------------------------------------------------------

export type GenLayerClient = ReturnType<typeof createClient>

let readClientSingleton: GenLayerClient | null = null

/** Read-only client: no wallet, no key — talks straight to Studionet RPC. */
export function getReadClient(): GenLayerClient {
  if (!readClientSingleton) {
    readClientSingleton = createClient({ chain: studionet })
  }
  return readClientSingleton
}

export interface WriteAccount {
  /** viem account object (local key) or plain address (browser wallet). */
  account: Account | Address
  /** Browser wallet provider, when the wallet signs via MetaMask/Rabby. */
  provider?: unknown
  address: Address
  mode: 'browser' | 'localkey'
}

/**
 * The per-call `account` genlayer-js expects in writeContract /
 * estimateTransactionFeesForWrite. It reads `senderAccount.address` when
 * encoding the consensus tx — a plain address *string* has no `.address`
 * property, so the sender encoded as `undefined` and viem threw
 * `Address "undefined" is invalid` on EVERY browser-wallet write
 * (Rabby/MetaMask), while the local-key path worked because it passes a
 * viem Account object. The header still showed the right address because
 * display uses `w.address`, not `w.account`.
 *
 * Do NOT "fix" this by passing the object as `config.account` in
 * getWriteClient: genlayer-js only routes eth_sendTransaction /
 * personal_sign to the browser provider when
 * `typeof config.account !== 'object'`, so the client config must keep
 * the raw string — only the per-call account is wrapped here.
 */
export function sdkAccount(w: WriteAccount): Account | Address {
  return typeof w.account === 'string'
    ? { address: w.address, type: 'json-rpc' }
    : w.account
}

/**
 * Write client for a connected wallet. For a browser wallet the provider
 * signs (MetaMask popup); for a local key the SDK signs in-memory.
 * The caller must have switched the browser wallet to Studionet first
 * (see lib/wallet.ts) — the SDK throws a clear chain-mismatch error
 * otherwise.
 */
export function getWriteClient(w: WriteAccount): GenLayerClient {
  if (w.mode === 'browser') {
    // Keep the raw address STRING as config.account on purpose:
    // genlayer-js routes eth_sendTransaction/personal_sign to the browser
    // provider only when `typeof config.account !== 'object'`. The
    // per-call account is wrapped by sdkAccount() in writeAndFinalize.
    return createClient({
      chain: studionet,
      account: w.account as Address,
      provider: w.provider as never,
    })
  }
  return createClient({ chain: studionet, account: w.account as Account })
}

/** Build a viem local account from a user-supplied private key (in-memory only). */
export function accountFromPrivateKey(key: `0x${string}`): Account {
  return createAccount(key)
}

// ---------------------------------------------------------------------------
// Normalizers — GenVM return values are loosely typed
// ---------------------------------------------------------------------------

function pick(obj: Record<string, unknown>, ...keys: string[]): unknown {
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null) return obj[k]
  }
  // case-insensitive fallback
  const lower: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(obj)) lower[k.toLowerCase()] = v
  for (const k of keys) {
    if (lower[k.toLowerCase()] !== undefined) return lower[k.toLowerCase()]
  }
  return undefined
}

export function toBig(v: unknown): bigint {
  if (typeof v === 'bigint') return v
  if (typeof v === 'number' && Number.isFinite(v)) return BigInt(Math.trunc(v))
  if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) return BigInt(v.trim())
  return 0n
}

function toNum(v: unknown): number | null {
  if (v === undefined || v === null || v === '') return null
  if (typeof v === 'bigint') return Number(v)
  if (typeof v === 'number') return v
  if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim()))
    return Number(v.trim())
  return null
}

function toStr(v: unknown): string {
  if (v === undefined || v === null) return ''
  return String(v)
}

function toBool(v: unknown): boolean | null {
  if (typeof v === 'boolean') return v
  if (typeof v === 'string') {
    if (v.toLowerCase() === 'true') return true
    if (v.toLowerCase() === 'false') return false
  }
  if (typeof v === 'bigint') return v !== 0n
  if (typeof v === 'number') return v !== 0
  return null
}

export function normalizeJoke(raw: unknown, id: number): Joke {
  if (raw === null || typeof raw !== 'object') return { ...ZERO_JOKE, id }
  const o = raw as Record<string, unknown>
  const verdictRaw = toStr(
    pick(o, 'verdict', 'status', 'decision'),
  ).toUpperCase()
  const verdict =
    verdictRaw === 'APPROVED' || verdictRaw === 'REJECTED'
      ? verdictRaw
      : verdictRaw
        ? verdictRaw
        : 'PENDING'
  return {
    id: toNum(pick(o, 'id', 'joke_id')) ?? id,
    text: toStr(pick(o, 'text', 'joke_text', 'joke')),
    name: toStr(pick(o, 'name', 'token_name')),
    symbol: toStr(pick(o, 'symbol', 'token_symbol')),
    funniness: toNum(pick(o, 'funniness', 'funny_score', 'humor')),
    originality: toNum(pick(o, 'originality', 'originality_score')),
    appropriateness: toBool(
      pick(o, 'appropriateness', 'appropriate', 'is_appropriate'),
    ),
    verdict,
    reason: toStr(pick(o, 'reason', 'explanation', 'judgement', 'judgment')),
    launched: toBool(pick(o, 'launched', 'is_launched')) ?? false,
    supply: toBig(pick(o, 'supply', 'total_supply')),
    price: toBig(pick(o, 'price', 'current_price')),
  }
}

export function normalizeToken(raw: unknown): TokenInfo {
  if (raw === null || typeof raw !== 'object')
    return { price: 0n, supply: 0n, reserve: 0n, launched: false }
  const o = raw as Record<string, unknown>
  return {
    price: toBig(pick(o, 'price', 'current_price')),
    supply: toBig(pick(o, 'supply', 'total_supply')),
    reserve: toBig(pick(o, 'reserve', 'gen_reserve')),
    launched: toBool(pick(o, 'launched', 'is_launched')) ?? false,
  }
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

function requireContract(): `0x${string}` {
  if (!CONTRACT_CONFIGURED || !CONTRACT_ADDRESS) {
    throw new Error(
      'Contract address not configured yet — set VITE_CONTRACT_ADDRESS.',
    )
  }
  return CONTRACT_ADDRESS
}

async function read(
  functionName: string,
  args: unknown[] = [],
): Promise<unknown> {
  const client = getReadClient()
  const out = (await client.readContract({
    address: requireContract(),
    functionName,
    args: args as never,
  })) as unknown
  // The contract's views return canonical JSON *strings* (get_joke /
  // get_jokes / get_token), not raw dicts — parse them here so every
  // caller works with plain objects/arrays. Non-JSON strings pass through.
  if (typeof out === 'string') {
    const t = out.trim()
    if (t.startsWith('{') || t.startsWith('[')) {
      try {
        return JSON.parse(t) as unknown
      } catch {
        return out
      }
    }
  }
  return out
}

/** All jokes, newest first. Probes get_jokes(), falls back to count + get_joke(i). */
export async function fetchJokes(): Promise<Joke[]> {
  // Preferred: one list call.
  try {
    const list = (await read('get_jokes')) as unknown
    if (Array.isArray(list)) {
      return list
        .map((raw, i) => normalizeJoke(raw, i))
        .sort((a, b) => b.id - a.id)
    }
  } catch {
    // fall through to the per-item path
  }
  const countRaw = await read('get_joke_count')
  const count = Number(toBig(countRaw))
  const jokes: Joke[] = []
  for (let i = 0; i < count; i++) {
    jokes.push(normalizeJoke(await read('get_joke', [i]), i))
  }
  return jokes.sort((a, b) => b.id - a.id)
}

export async function fetchJoke(id: number): Promise<Joke> {
  return normalizeJoke(await read('get_joke', [id]), id)
}

export async function fetchJokeCount(): Promise<number> {
  try {
    return Number(toBig(await read('get_joke_count')))
  } catch {
    return (await fetchJokes()).length
  }
}

export async function fetchToken(jokeId: number): Promise<TokenInfo> {
  return normalizeToken(await read('get_token', [jokeId]))
}

export async function fetchBalance(
  user: Address,
  jokeId: number,
): Promise<bigint> {
  // GOTCHA: genlayer-js does no schema-aware arg conversion — a plain
  // "0x..." string is encoded as a *string* and never equals a stored
  // Address, so get_balance silently read 0 for a real 500-token balance.
  // Address args must be CalldataAddress instances (20 bytes).
  return toBig(
    await read('get_balance', [new CalldataAddress(hexToBytes(user)), jokeId]),
  )
}

/** Current GEN balance of an address on Studionet (via the SDK client). */
export async function fetchGenBalance(address: Address): Promise<bigint> {
  const client = getReadClient()
  return await client.getBalance({ address })
}

// ---------------------------------------------------------------------------
// Writes — fee estimation + full lifecycle
// ---------------------------------------------------------------------------

export type TxPhase =
  | 'submitted'
  | 'waiting-validators'
  | 'finalized'
  | 'reading-back'
  | 'confirmed'

/** Numeric fallbacks for decision fields (the SDK also exposes *Name strings). */
const STATUS_NUMBER_TO_NAME: Record<string, string> = {
  '0': 'UNINITIALIZED',
  '1': 'PENDING',
  '2': 'PROPOSING',
  '3': 'COMMITTING',
  '4': 'REVEALING',
  '5': 'ACCEPTED',
  '6': 'UNDETERMINED',
  '7': 'FINALIZED',
  '8': 'CANCELED',
  '9': 'APPEAL_REVEALING',
  '10': 'APPEAL_COMMITTING',
  '11': 'VALIDATORS_TIMEOUT',
  '12': 'LEADER_TIMEOUT',
  '13': 'LEADER_REVEALING',
}
const EXEC_NUMBER_TO_NAME: Record<string, string> = {
  '0': 'NOT_VOTED',
  '1': 'FINISHED_WITH_RETURN',
  '2': 'FINISHED_WITH_ERROR',
  '3': 'TIMEOUT',
  '4': 'NONDET_DISAGREE',
  '5': 'DETERMINISTIC_VIOLATION',
}

export interface TxProgress {
  phase: TxPhase
  hash: string
  note: string
}

async function estimateFeesFor(
  client: GenLayerClient,
  w: WriteAccount,
  functionName: string,
  args: unknown[],
  value?: bigint,
) {
  // Per-write estimate is the recommended route; the generic estimate
  // with 3 initial validators is the proven fallback (Portal math:
  // feeValue ~100000000000010352).
  try {
    return await client.estimateTransactionFeesForWrite({
      account: sdkAccount(w) as never,
      address: requireContract(),
      functionName,
      args: args as never,
      ...(value !== undefined ? { value } : {}),
    })
  } catch {
    return await client.estimateTransactionFees({
      numOfInitialValidators: 3,
    } as never)
  }
}

export interface WriteResult {
  hash: string
}

/**
 * Send a contract write and wait until validators FINALIZE it.
 * onProgress is called at every phase so the UI can show the full
 * lifecycle instead of going silent while consensus runs.
 *
 * UNDETERMINED is surfaced honestly: we first wait for the *decision*
 * (waitForDecision returns on ACCEPTED / UNDETERMINED / timeouts). An
 * UNDETERMINED tx never finalizes — without this check the old code sat
 * on waitUntil:'finalized' until the retry budget ran out and reported a
 * misleading timeout. A decision of UNDETERMINED (or a validator/leader
 * timeout, or FINISHED_WITH_ERROR) throws here with the status in the
 * message, so the UI shows what actually happened instead of pretending
 * the write succeeded. No state changed on-chain in that case; the fee
 * was still spent and retrying is the remedy.
 */
export async function writeAndFinalize(
  w: WriteAccount,
  functionName: string,
  args: unknown[],
  opts: { value?: bigint; onProgress?: (p: TxProgress) => void } = {},
): Promise<WriteResult> {
  const client = getWriteClient(w)
  const fees = await estimateFeesFor(
    client,
    w,
    functionName,
    args,
    opts.value,
  )
  const hash = (await client.writeContract({
    account: sdkAccount(w) as never,
    address: requireContract(),
    functionName,
    args: args as never,
    ...(opts.value !== undefined ? { value: opts.value } : {}),
    fees: fees as never,
  })) as string
  opts.onProgress?.({
    phase: 'submitted',
    hash,
    note: 'Transaction submitted to Studionet.',
  })
  opts.onProgress?.({
    phase: 'waiting-validators',
    hash,
    note: 'Waiting for validators to reach consensus — this can take a minute or more.',
  })
  const decision = (await client.waitForDecision({
    hash: hash as never,
    interval: 5000,
    retries: 180,
  })) as unknown as Record<string, unknown>
  const statusName =
    typeof decision.statusName === 'string'
      ? decision.statusName
      : STATUS_NUMBER_TO_NAME[String(decision.status)] ?? String(decision.status)
  const execName =
    typeof decision.txExecutionResultName === 'string'
      ? decision.txExecutionResultName
      : EXEC_NUMBER_TO_NAME[String(decision.txExecutionResult)] ??
        String(decision.txExecutionResult)
  if (statusName === 'UNDETERMINED') {
    throw new Error(
      `UNDETERMINED: validators could not reach consensus on this transaction (${hash}). No state changed on-chain and the fee was spent — retrying is the remedy.`,
    )
  }
  if (
    statusName === 'VALIDATORS_TIMEOUT' ||
    statusName === 'LEADER_TIMEOUT' ||
    statusName === 'CANCELED'
  ) {
    throw new Error(
      `${statusName}: the transaction did not reach consensus (${hash}). No state changed on-chain — retrying is the remedy.`,
    )
  }
  if (execName === 'FINISHED_WITH_ERROR') {
    throw new Error(
      `Transaction finished with an error — the contract reverted (${hash}). Check the explorer for the reason; no state changed.`,
    )
  }
  await client.waitForTransactionReceipt({
    hash: hash as never,
    waitUntil: 'finalized',
    interval: 5000,
    retries: 120,
  })
  opts.onProgress?.({
    phase: 'finalized',
    hash,
    note: 'Validators finalized the transaction.',
  })
  return { hash }
}

/** Poll a read until `check` passes or the timeout hits. */
export async function pollUntil<T>(
  fn: () => Promise<T>,
  check: (v: T) => boolean,
  opts: {
    timeoutMs?: number
    intervalMs?: number
    onTick?: (elapsedMs: number) => void
  } = {},
): Promise<T> {
  const timeoutMs = opts.timeoutMs ?? 300_000
  const intervalMs = opts.intervalMs ?? 3000
  const started = Date.now()
  for (;;) {
    const v = await fn()
    if (check(v)) return v
    if (Date.now() - started > timeoutMs) {
      throw new Error(
        'Timed out waiting for the new state to appear on-chain. The transaction itself finalized — try refreshing the board.',
      )
    }
    opts.onTick?.(Date.now() - started)
    await sleep(intervalMs)
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// --- High-level actions -----------------------------------------------------

export async function submitJoke(
  w: WriteAccount,
  jokeText: string,
  tokenName: string,
  tokenSymbol: string,
  onProgress?: (p: TxProgress) => void,
): Promise<{ hash: string; joke: Joke }> {
  const before = await fetchJokeCount().catch(() => 0)
  const { hash } = await writeAndFinalize(
    w,
    'submit_joke',
    [jokeText, tokenName, tokenSymbol],
    { onProgress },
  )
  onProgress?.({
    phase: 'reading-back',
    hash,
    note: 'Finalized. Reading back the LLM verdict from the contract…',
  })
  // submit_joke returns the joke id on-chain, but a write only returns the
  // tx hash — find the new joke by the count increment, then read it.
  const jokes = await pollUntil(
    () => fetchJokes(),
    (list) => list.length > before,
    { onTick: () => onProgress?.({ phase: 'reading-back', hash, note: 'Finalized. Reading back the LLM verdict from the contract…' }) },
  )
  const joke =
    jokes.find((j) => j.text === jokeText && j.name === tokenName) ??
    jokes[0]
  onProgress?.({ phase: 'confirmed', hash, note: 'Verdict is on-chain.' })
  return { hash, joke }
}

export async function launchToken(
  w: WriteAccount,
  jokeId: number,
  onProgress?: (p: TxProgress) => void,
): Promise<{ hash: string }> {
  const { hash } = await writeAndFinalize(w, 'launch_token', [jokeId], {
    onProgress,
  })
  onProgress?.({
    phase: 'reading-back',
    hash,
    note: 'Finalized. Confirming the token is live…',
  })
  await pollUntil(() => fetchToken(jokeId), (t) => t.launched, {
    onTick: () => onProgress?.({ phase: 'reading-back', hash, note: 'Finalized. Confirming the token is live…' }),
  })
  onProgress?.({ phase: 'confirmed', hash, note: 'Token is live.' })
  return { hash }
}

export async function buyTokens(
  w: WriteAccount,
  jokeId: number,
  genAmountWei: bigint,
  onProgress?: (p: TxProgress) => void,
): Promise<{ hash: string }> {
  const before = w.address
    ? await fetchBalance(w.address, jokeId).catch(() => 0n)
    : 0n
  // Contract signature is buy(joke_id) — GEN travels as tx `value`, NOT
  // as a second argument. Passing genAmountWei as an arg breaks the call.
  const { hash } = await writeAndFinalize(w, 'buy', [jokeId], {
    value: genAmountWei,
    onProgress,
  })
  onProgress?.({
    phase: 'reading-back',
    hash,
    note: 'Finalized. Reading back your new token balance…',
  })
  await pollUntil(
    () => fetchBalance(w.address, jokeId),
    (bal) => bal > before,
    { onTick: () => onProgress?.({ phase: 'reading-back', hash, note: 'Finalized. Reading back your new token balance…' }) },
  ).catch(() => undefined) // balance read-back is best-effort; receipt is truth
  onProgress?.({ phase: 'confirmed', hash, note: 'Buy confirmed.' })
  return { hash }
}

export async function sellTokens(
  w: WriteAccount,
  jokeId: number,
  tokenAmount: bigint,
  onProgress?: (p: TxProgress) => void,
): Promise<{ hash: string }> {
  const before = await fetchBalance(w.address, jokeId).catch(() => 0n)
  const { hash } = await writeAndFinalize(w, 'sell', [jokeId, tokenAmount], {
    onProgress,
  })
  onProgress?.({
    phase: 'reading-back',
    hash,
    note: 'Finalized. Reading back your new token balance…',
  })
  await pollUntil(
    () => fetchBalance(w.address, jokeId),
    (bal) => bal < before,
    { onTick: () => onProgress?.({ phase: 'reading-back', hash, note: 'Finalized. Reading back your new token balance…' }) },
  ).catch(() => undefined)
  onProgress?.({ phase: 'confirmed', hash, note: 'Sell confirmed.' })
  return { hash }
}

// ---------------------------------------------------------------------------
// Formatting + quotes
// ---------------------------------------------------------------------------

export function formatGen(wei: bigint): string {
  const s = formatUnits(wei, GEN_DECIMALS)
  const n = Number(s)
  if (n === 0) return '0'
  if (n < 0.0001) return '<0.0001'
  return n.toLocaleString('en-US', { maximumFractionDigits: 6 })
}

export function formatTokens(amount: bigint): string {
  const s = formatUnits(amount, GEN_DECIMALS)
  const n = Number(s)
  if (n === 0) return '0'
  if (n < 0.0001) return '<0.0001'
  return n.toLocaleString('en-US', { maximumFractionDigits: 4 })
}

export function parseGen(input: string): bigint {
  return parseUnits(input.trim() === '' ? '0' : input.trim(), GEN_DECIMALS)
}

/**
 * Quote preview from the live curve price. This is an estimate from the
 * current spot price — the exact amount is whatever the contract credits,
 * read back after the tx confirms. No slippage setting: GenLayer writes
 * carry exact amounts, not min-outs.
 */
export function quoteBuy(genWei: bigint, priceWeiPerToken: bigint): bigint {
  if (genWei <= 0n || priceWeiPerToken <= 0n) return 0n
  // price is GEN (wei) per 1 token (18 decimals): tokens = gen / price.
  return (genWei * 10n ** BigInt(GEN_DECIMALS)) / priceWeiPerToken
}

export function quoteSell(tokenAmount: bigint, priceWeiPerToken: bigint): bigint {
  if (tokenAmount <= 0n || priceWeiPerToken <= 0n) return 0n
  return (tokenAmount * priceWeiPerToken) / 10n ** BigInt(GEN_DECIMALS)
}

/** One short human line for a raw SDK/wallet error. Raw text goes in Details. */
export function humanizeError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e)
  if (/user rejected|user denied|rejected the request/i.test(msg))
    return 'Transaction rejected in your wallet. Nothing was sent.'
  if (/FeeValueMustBeNonZero|fee/i.test(msg) && /insufficient/i.test(msg))
    return 'Not enough GEN to cover the consensus fee — top up test GEN first.'
  if (/insufficient funds|insufficient balance/i.test(msg))
    return 'Not enough GEN in your wallet for this transaction.'
  if (/wrong chain|chain.*mismatch|chain id/i.test(msg))
    return 'Your wallet is on the wrong network — switch it to GenLayer Studionet (chain 61999) and try again.'
  if (/timeout|timed out/i.test(msg))
    return 'The network took too long to answer — the transaction may still finalize. Check the explorer before retrying.'
  if (/not configured|VITE_CONTRACT_ADDRESS/i.test(msg))
    return 'The Jokes contract is not deployed yet — check back once the address is wired in.'
  if (/UNDETERMINED|undetermined/i.test(msg))
    return 'Validators could not decide this transaction. It may need an appeal or a retry.'
  return 'Transaction failed. Tap Details below for the full error.'
}

export { CHAIN_ID }
