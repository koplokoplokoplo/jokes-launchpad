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
import { hexToBytes, parseUnits } from 'viem'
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
  /** Submitter address (0x…), stored on-chain by submit_joke. */
  submitter: string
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
  submitter: '',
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
    submitter: toStr(pick(o, 'submitter', 'sender', 'author')),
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
        .filter((j) => !isHiddenTestJoke(j))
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
  return jokes
    .filter((j) => !isHiddenTestJoke(j))
    .sort((a, b) => b.id - a.id)
}

/**
 * Test data that lives on-chain but must never render on the board:
 * the "Restore Test" joke submitted while debugging the wallet wiring.
 * On-chain state is untouched — this only filters the display.
 */
const HIDDEN_TEST_SYMBOLS = ['RST']

export function isHiddenTestJoke(j: Joke): boolean {
  return HIDDEN_TEST_SYMBOLS.includes(j.symbol.trim().toUpperCase())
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
//
// UNITS — the two numbers on this page are NOT the same kind of number:
//   * GEN amounts are wei (18 decimals): 1 GEN = 10^18 wei.
//   * Joke-token amounts are PLAIN integer counts: 1,499 tokens means
//     supply = 1499, not 1499 * 10^18. The old code ran token counts
//     through the 18-decimal formatter, so every supply showed "<0.0001"
//     and every sell tried to sell amount * 10^18 tokens (always
//     reverting "insufficient balance"). Token counts go through
//     formatTokenCount / parseTokenCount, never through formatGen.
// ---------------------------------------------------------------------------

/** Bonding-curve constants, mirroring the contract (see CONTRACT.md). */
export const CURVE_P0 = 10n ** 12n // 0.000001 GEN per token at supply 0
export const CURVE_K = 1_000_000n // +0.000000000001 GEN per token of supply

/** Marginal price in wei per token at a given supply: P0 + K * supply. */
export function priceAt(supply: bigint): bigint {
  return CURVE_P0 + CURVE_K * supply
}

/**
 * Format a GEN amount (wei) exactly: up to 12 decimals, trailing zeros
 * trimmed, thousands separators on the integer part. 12 decimals is
 * exact for every price on this curve (P0 is 10^-6 GEN, K is 10^-12 GEN
 * per token), so two different prices never collapse into one string.
 * Never returns "<0.0001" — a real price is always shown.
 */
export function formatGen(wei: bigint): string {
  const neg = wei < 0n
  const abs = neg ? -wei : wei
  const intPart = abs / 10n ** 18n
  const fracPart = abs % 10n ** 18n
  const intStr = intPart.toLocaleString('en-US')
  if (fracPart === 0n) return `${neg ? '-' : ''}${intStr}`
  // Exact 18-digit fraction, trimmed, capped at 12 decimals for display.
  const fracStr = fracPart
    .toString()
    .padStart(18, '0')
    .slice(0, 12)
    .replace(/0+$/, '')
  if (fracStr === '') return `${neg ? '-' : ''}${intStr}`
  return `${neg ? '-' : ''}${intStr}.${fracStr}`
}

/**
 * Format a joke-token amount: a plain integer count with thousands
 * separators, e.g. 1,499 — no decimal scaling, no unit confusion.
 */
export function formatTokenCount(amount: bigint): string {
  return amount.toLocaleString('en-US')
}

/** Parse a GEN amount ("0.1" -> 10^17 wei). Throws on unparseable input. */
export function parseGen(input: string): bigint {
  return parseUnits(input.trim() === '' ? '0' : input.trim(), GEN_DECIMALS)
}

/**
 * Parse a joke-token amount. Tokens are whole units only — "1.5" is not
 * a valid amount. Returns null for empty input, throws for anything
 * else unparseable (letters, "1.2.3", negatives, decimals).
 */
export function parseTokenCount(input: string): bigint | null {
  const t = input.trim()
  if (t === '') return null
  if (!/^\d+$/.test(t)) throw new Error('not a whole number of tokens')
  return BigInt(t)
}

/**
 * Buy quote — the CONTRACT's exact math, not an idealized curve:
 *   tokens = genWei // priceAt(supply_before)
 * Every token in one buy executes at the marginal price quoted at the
 * current supply (the contract does not integrate the curve), so the
 * quote is exact for the tokens received — but the marginal price moves
 * to priceAt(supply + tokens) right after, which the caller should show
 * as price impact.
 */
export function quoteBuy(
  genWei: bigint,
  supply: bigint,
): { tokens: bigint; priceBefore: bigint; priceAfter: bigint } {
  const priceBefore = priceAt(supply)
  if (genWei <= 0n || priceBefore <= 0n)
    return { tokens: 0n, priceBefore, priceAfter: priceBefore }
  const tokens = genWei / priceBefore
  return { tokens, priceBefore, priceAfter: priceAt(supply + tokens) }
}

/**
 * Sell quote — the CONTRACT's exact math:
 *   refund = tokenAmount * priceAt(supply - tokenAmount)
 * The price is taken AFTER the burn (supply falls, so the price falls),
 * which is why a sell always pays slightly less per token than the
 * current spot price. Callers must check tokenAmount <= supply first.
 */
export function quoteSell(
  tokenAmount: bigint,
  supply: bigint,
): { refund: bigint; priceBefore: bigint; priceAfter: bigint } {
  const priceBefore = priceAt(supply)
  if (tokenAmount <= 0n || tokenAmount > supply)
    return { refund: 0n, priceBefore, priceAfter: priceBefore }
  const priceAfter = priceAt(supply - tokenAmount)
  return { refund: tokenAmount * priceAfter, priceBefore, priceAfter }
}

/** Integer square root (floor) for bigints — Newton's method. */
export function bigintSqrt(n: bigint): bigint {
  if (n < 0n) throw new Error('sqrt of a negative number')
  if (n < 2n) return n
  let x = n
  let y = (x + 1n) / 2n
  while (y < x) {
    x = y
    y = (x + n / x) / 2n
  }
  return x
}

/**
 * Largest sell amount T (0 <= T <= min(balance, supply)) whose refund
 * the reserve can actually pay: refund(T) = T * priceAt(supply - T).
 *
 * Writing A = priceAt(supply) (the current spot price), refund(T) =
 * A*T - K*T^2 — a concave quadratic. Solving A*T - K*T^2 = reserve
 * gives T = (A - sqrt(A^2 - 4*K*reserve)) / (2K) (the smaller root:
 * the most you can sell before the refund climbs past the reserve).
 * If the discriminant is <= 0 the refund never exceeds the reserve,
 * so the whole balance is sellable.
 *
 * Why this matters — the curve is insolvent for partial sells (verified
 * on-chain 2026-12-11, $GASLIT): buys charge price(supply_before) for
 * ALL tokens, so the reserve always lags the curve value of the
 * outstanding supply, and the first partial seller takes more than
 * their share. Selling 50,000 of 100,000 $GASLIT refunded 0.0525 GEN
 * (more than half the 0.1 GEN reserve); the remaining 50,000 would
 * refund 0.05 GEN against a 0.0475 GEN reserve, and the contract
 * rejects that sell. This is a CONTRACT design flaw, not a UI bug —
 * the UI can only compute and warn. Sell 100% at once refunds exactly
 * (the contract invariant holds when nobody has taken an early cut).
 */
export function maxSellable(
  supply: bigint,
  reserve: bigint,
  balance: bigint,
): bigint {
  const cap = balance < supply ? balance : supply
  if (cap <= 0n) return 0n
  const A = priceAt(supply)
  const disc = A * A - 4n * CURVE_K * reserve
  if (disc <= 0n) return cap
  const t = (A - bigintSqrt(disc)) / (2n * CURVE_K)
  if (t < 0n) return 0n
  return t > cap ? cap : t
}

// ---------------------------------------------------------------------------
// Local transaction log — "my transactions" for the detail view.
//
// The contract stores NO tx hashes and NO timestamps, so the only
// on-chain history is what the contract state itself shows. Transactions
// made from THIS browser are recorded in localStorage (hash, kind, time,
// a short human label) and shown on the detail page as "Your
// transactions". They are local-only: another browser never sees them,
// and clearing browser data clears them. Full on-chain trade history
// and holder lists need an event indexer, which does not exist.
// ---------------------------------------------------------------------------

export interface MyTx {
  jokeId: number
  kind: 'submit' | 'launch' | 'buy' | 'sell'
  hash: string
  at: number
  detail: string
}

const MY_TX_KEY = 'jokes-launchpad:my-txs'
const MY_TX_MAX = 200

export function recordMyTx(tx: MyTx): void {
  try {
    const raw = window.localStorage.getItem(MY_TX_KEY)
    const list: MyTx[] = raw ? (JSON.parse(raw) as MyTx[]) : []
    const next = [tx, ...list.filter((t) => t.hash !== tx.hash)].slice(0, MY_TX_MAX)
    window.localStorage.setItem(MY_TX_KEY, JSON.stringify(next))
  } catch {
    /* storage unavailable — the log just won't persist */
  }
}

export function getMyTxs(jokeId?: number): MyTx[] {
  try {
    const raw = window.localStorage.getItem(MY_TX_KEY)
    if (!raw) return []
    const list = JSON.parse(raw) as MyTx[]
    const all = Array.isArray(list) ? list : []
    return jokeId === undefined
      ? all
      : all.filter((t) => t.jokeId === jokeId)
  } catch {
    return []
  }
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
