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
 * Two genlayer-js gotchas, both fixed here (see README "Deploy & call"):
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
import { CHAIN_ID, CONTRACT_ADDRESS, GEN_DECIMALS } from './config'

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
  /** GEN reserve, from get_joke/get_jokes (live — buy/sell update the record). */
  reserve: bigint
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
  reserve: 0n,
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
    reserve: toBig(pick(o, 'reserve', 'gen_reserve')),
  }
}

/**
 * Which of the three judge rules a joke failed, in plain words.
 * Empty for APPROVED/PENDING jokes and for unscored ones. Used by the
 * detail page and the submit result so a REJECTED joke says exactly
 * which bar it missed ("Funny 6/10 is below the required 7/10") instead
 * of sounding like a launch that is merely pending.
 */
export function failedRules(joke: Joke): string[] {
  if (joke.verdict.toUpperCase() !== 'REJECTED') return []
  const out: string[] = []
  if (joke.funniness !== null && joke.funniness < 7)
    out.push(`Funny ${joke.funniness}/10 is below the required 7/10`)
  if (joke.originality !== null && joke.originality < 5)
    out.push(`Originality ${joke.originality}/10 is below the required 5/10`)
  if (joke.appropriateness === false)
    out.push('Appropriateness did not pass')
  return out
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

/**
 * Read a view from the configured contract. JSON-string views are
 * parsed before returning (see gotcha 1 in the file header).
 */
async function read(
  functionName: string,
  args: unknown[] = [],
): Promise<unknown> {
  const client = getReadClient()
  const out = (await client.readContract({
    address: CONTRACT_ADDRESS,
    functionName,
    args: args as never,
  })) as unknown
  if (typeof out === 'string') {
    // Python-strip parity, not JS trim(): a contract view returns
    // canonical JSON, but if a leading U+0085 ever preceded the brace,
    // JS trim() would leave it and the JSON would go unparsed.
    const t = stripPythonWhitespace(out)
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
  return HIDDEN_TEST_SYMBOLS.includes(stripPythonWhitespace(j.symbol).toUpperCase())
}

export async function fetchJoke(id: number): Promise<Joke> {
  return normalizeJoke(await read('get_joke', [id]), id)
}

export async function fetchJokeCount(): Promise<number> {
  try {
    return Number(toBig(await read('get_joke_count')))
  } catch {
    // Fallback: fetchJokes filters hidden test jokes, so its length can
    // undercount — derive the count from the highest id instead, so
    // /joke/999 is still a certain "not found".
    const jokes = await fetchJokes()
    return jokes.reduce((max, j) => Math.max(max, j.id + 1), 0)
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
  const target = CONTRACT_ADDRESS
  // Per-write estimate is the recommended route; the generic estimate
  // with 3 initial validators is the proven fallback (Portal math:
  // feeValue ~100000000000010352).
  try {
    return await client.estimateTransactionFeesForWrite({
      account: sdkAccount(w) as never,
      address: target,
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
  opts: {
    value?: bigint
    onProgress?: (p: TxProgress) => void
  } = {},
): Promise<WriteResult> {
  const client = getWriteClient(w)
  const target = CONTRACT_ADDRESS
  const fees = await estimateFeesFor(
    client,
    w,
    functionName,
    args,
    opts.value,
  )
  const hash = (await client.writeContract({
    account: sdkAccount(w) as never,
    address: target,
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
    // Tag the error so the submit page can show the dedicated
    // consensus-failed notice (with a Try again button) instead of a
    // generic "transaction failed". This is expected GenLayer behaviour:
    // the validators disagreed, 3 rotations were exhausted, and no
    // state changed on-chain. There is no appeal path; resubmitting
    // the same joke is the remedy.
    throw new Error(
      `CONSENSUS_FAILED: validators could not reach consensus on this transaction (${hash}). No state changed on-chain and nothing was charged beyond the submit fee.`,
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

// --- Cross-tab submit coordination -----------------------------------------
//
// Steward round 2: two tabs of the same wallet submitting the IDENTICAL
// draft (same text, name, symbol) before either record is appended would
// both scan to the FIRST matching id, so the second tab's result card
// could show the first joke and offer to launch it. The tx return value
// cannot fix this: submit_joke returns joke_id on-chain, but genlayer-js
// 2.2.0 exposes no return value (GenLayerTransaction has no return/output
// field; txDataDecoded is the call inputs, eqBlocksOutputs is opaque hex,
// txReceipt is legacy/unavailable — re-checked against the installed
// types). So the fix is coordination, in two layers:
//
//  (1) Cross-tab serialization: a per-draft localStorage lock, held from
//      just before the write until the read-back returns. A second tab
//      with the same draft identity waits for the first tab to finish,
//      then re-snapshots `before` AFTER the wait, so its scan range
//      starts past the first tab's joke and cannot return it. The lock
//      is per draft identity (wallet + trimmed text + name + symbol),
//      never global: different jokes from different tabs still submit
//      concurrently. A 5-minute expiry stops a crashed tab locking
//      forever, and a 5-minute wait cap stops a tab hanging forever.
//  (2) Claim registry as a backstop: after the scan finds a candidate id,
//      it is claimed under our tx hash. A scan skips ids already claimed
//      by a different tx hash. Claims are best-effort coordination, not
//      security, and never block a legitimate sequential resubmit: a
//      failed submit claims nothing, and a resubmit's scan range starts
//      after the previous id anyway. Claims expire after 1 hour so the
//      registry does not grow forever.
//
// All helpers degrade silently to no-ops when localStorage is
// unavailable, so a private-mode browser still submits (without the
// cross-tab protection).

const SUBMIT_LOCK_PREFIX = 'jokes-launchpad:submit-lock:'
const SUBMIT_CLAIMS_KEY = 'jokes-launchpad:submit-claims'
const SUBMIT_LOCK_TTL_MS = 5 * 60 * 1000
const SUBMIT_LOCK_WAIT_MS = 5 * 60 * 1000
const SUBMIT_CLAIM_TTL_MS = 60 * 60 * 1000

function storageGet(key: string): string | null {
  try {
    if (typeof window === 'undefined') return null
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function storageSet(key: string, value: string): void {
  try {
    if (typeof window === 'undefined') return
    window.localStorage.setItem(key, value)
  } catch {
    /* storage unavailable: coordination degrades to no-op */
  }
}

function storageRemove(key: string): void {
  try {
    if (typeof window === 'undefined') return
    window.localStorage.removeItem(key)
  } catch {
    /* ignore */
  }
}

/** FNV-1a hash, hex: a short stable identity for a draft, for the lock key. */
function fnv1a(str: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16)
}

function submitLockKey(
  address: string,
  jokeText: string,
  tokenName: string,
  tokenSymbol: string,
): string {
  return (
    SUBMIT_LOCK_PREFIX +
    fnv1a(
      JSON.stringify([
        address.trim().toLowerCase(),
        stripPythonWhitespace(jokeText),
        stripPythonWhitespace(tokenName),
        stripPythonWhitespace(tokenSymbol),
      ]),
    )
  )
}

interface SubmitLock {
  token: string
  at: number
}

function readSubmitLock(key: string): SubmitLock | null {
  const raw = storageGet(key)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as SubmitLock
    if (
      typeof parsed.token !== 'string' ||
      typeof parsed.at !== 'number' ||
      Date.now() - parsed.at > SUBMIT_LOCK_TTL_MS
    ) {
      return null // stale or malformed: treat as free
    }
    return parsed
  } catch {
    return null
  }
}

/**
 * Acquire the per-draft lock. Returns our random token on success, or
 * null when another tab holds a fresh lock for the same draft identity.
 */
function tryAcquireSubmitLock(key: string): string | null {
  if (readSubmitLock(key) !== null) return null
  const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  storageSet(key, JSON.stringify({ token, at: Date.now() }))
  // Another tab may have won the race between our read and our write;
  // the value we just wrote is ours only if it is still there.
  const back = readSubmitLock(key)
  if (back !== null && back.token === token) return token
  return null
}

/** Release the lock, but only if we still own it. */
function releaseSubmitLock(key: string, token: string): void {
  const current = readSubmitLock(key)
  if (current !== null && current.token === token) storageRemove(key)
}

/**
 * Wait for a fresh lock on the same draft identity to release, polling
 * localStorage about once a second. Returns when the lock is gone (or
 * expired) or when the wait budget runs out — callers proceed either way
 * rather than hanging forever, with the claim registry as the backstop.
 */
async function waitForSubmitLock(
  key: string,
  onProgress?: (p: TxProgress) => void,
): Promise<void> {
  const started = Date.now()
  for (;;) {
    if (readSubmitLock(key) === null) return
    if (Date.now() - started > SUBMIT_LOCK_WAIT_MS) return
    onProgress?.({
      phase: 'waiting-validators',
      hash: '',
      note: 'Another tab is submitting the same joke — waiting for it to finish so the two submissions are not mixed up…',
    })
    await sleep(1000)
  }
}

interface SubmitClaim {
  hash: string
  at: number
}

type SubmitClaims = Record<string, SubmitClaim>

function readSubmitClaims(): SubmitClaims {
  const raw = storageGet(SUBMIT_CLAIMS_KEY)
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as SubmitClaims
    if (parsed === null || typeof parsed !== 'object') return {}
    const now = Date.now()
    const pruned: SubmitClaims = {}
    for (const [id, claim] of Object.entries(parsed)) {
      if (
        claim &&
        typeof claim.hash === 'string' &&
        typeof claim.at === 'number' &&
        now - claim.at <= SUBMIT_CLAIM_TTL_MS
      ) {
        pruned[id] = claim
      }
    }
    return pruned
  } catch {
    return {}
  }
}

/** True when this id is claimed by a DIFFERENT tx hash than ours. */
function isClaimedByOther(id: number, hash: string): boolean {
  const claim = readSubmitClaims()[String(id)]
  return claim !== undefined && claim.hash !== hash
}

/**
 * Claim an id under our tx hash. Returns false when another tx already
 * claimed it (the caller should re-scan for the next unclaimed match).
 */
function claimJokeId(id: number, hash: string): boolean {
  const claims = readSubmitClaims()
  const existing = claims[String(id)]
  if (existing !== undefined && existing.hash !== hash) return false
  claims[String(id)] = { hash, at: Date.now() }
  storageSet(SUBMIT_CLAIMS_KEY, JSON.stringify(claims))
  return true
}

// --- Cross-tab trade lock ---------------------------------------------------
//
// Secondary hardening for trades only (same localStorage pattern as the
// submit lock above): two tabs of the same wallet trading the same token
// serialize, so one tab's balance read-back cannot land between the
// other tab's submit and settle. This is NOT the fix for fill
// attribution — it cannot cover other devices, and the confirmation
// copy stays correct even without it (see buildBuyConfirmation /
// buildSellConfirmation: no balance delta is ever reported as a fill).
// The lock degrades to a no-op when localStorage is unavailable.

const TRADE_LOCK_PREFIX = 'jokes-launchpad:trade-lock:'
const TRADE_LOCK_TTL_MS = 5 * 60 * 1000
const TRADE_LOCK_WAIT_MS = 5 * 60 * 1000

/** Lock identity: one wallet trading one token. */
export function tradeLockKey(address: string, jokeId: number): string {
  return (
    TRADE_LOCK_PREFIX +
    fnv1a(JSON.stringify([address.trim().toLowerCase(), jokeId]))
  )
}

function readTradeLock(key: string): SubmitLock | null {
  const raw = storageGet(key)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as SubmitLock
    if (
      typeof parsed.token !== 'string' ||
      typeof parsed.at !== 'number' ||
      Date.now() - parsed.at > TRADE_LOCK_TTL_MS
    ) {
      return null // stale or malformed: treat as free
    }
    return parsed
  } catch {
    return null
  }
}

/** Acquire the trade lock. Returns our token, or null when another tab holds it. */
export function tryAcquireTradeLock(key: string): string | null {
  if (readTradeLock(key) !== null) return null
  const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  storageSet(key, JSON.stringify({ token, at: Date.now() }))
  const back = readTradeLock(key)
  if (back !== null && back.token === token) return token
  return null
}

/** Release the trade lock, but only if we still own it. */
export function releaseTradeLock(key: string, token: string): void {
  const current = readTradeLock(key)
  if (current !== null && current.token === token) storageRemove(key)
}

/**
 * Wait for a fresh trade lock to release, polling localStorage about
 * once a second. Returns when the lock is gone (or expired) or when the
 * wait budget runs out — callers proceed either way rather than hanging
 * forever, with the no-delta confirmation as the backstop.
 */
export async function waitForTradeLock(
  key: string,
  onProgress?: (p: TxProgress) => void,
): Promise<void> {
  const started = Date.now()
  for (;;) {
    if (readTradeLock(key) === null) return
    if (Date.now() - started > TRADE_LOCK_WAIT_MS) return
    onProgress?.({
      phase: 'waiting-validators',
      hash: '',
      note: 'Another tab is trading this token — waiting for it to finish so the two trades are not mixed up…',
    })
    await sleep(1000)
  }
}

// --- Duplicate rejection (v5 contract) -------------------------------------
//
// The v5 contract rejects a submission whose JOKE TEXT is already
// recorded — same normalized text (trimmed only), whatever token name or
// symbol it carries, from any wallet or device — BEFORE the LLM jury
// runs. Same name/symbol with different text is FINE; the same text
// with a different name/symbol is a duplicate. (v3 keyed the duplicate
// on text + name + symbol, which was wrong in both directions: it let
// the same joke through under a fresh name/symbol and blocked a
// different joke that reused a name/symbol.)
// The contract check is the source of truth; the helpers below are the
// frontend companion: a pre-submit guard (no wallet prompt, no fee when
// the joke text is already recorded) and graceful handling of the
// contract revert (which is how a cross-device duplicate surfaces, since
// the pre-submit guard can only see what this browser has read).
//
// Normalization MUST match duplicate_key() in
// contracts/jokes_launchpad_v5.py exactly, or the guard and the contract
// would disagree about what counts as identical: the joke text, trimmed
// only — case, internal spacing, and punctuation untouched. Token name
// and symbol are NOT part of the duplicate identity.
//
// "Trimmed" here means Python's str.strip(), NOT JavaScript's
// String.trim(): Python strips U+0085 (NEL) as whitespace, JavaScript
// does not, so a joke submitted with a leading U+0085 is stored on-chain
// without it while a JS-trimmed lookup key still carries it — the
// read-back scan then never matches the stored record and a successful
// submission is misreported as a consensus failure. Python's strip set
// is the characters where str.isspace() is true: \t \n \v \f \r, space,
// U+001C–U+001F, U+0085, U+00A0, U+1680, U+2000–U+200A, U+2028, U+2029,
// U+202F, U+205F, U+3000. Every normalization of joke text, name, or
// symbol in this file goes through this function so the frontend and
// the contract can never disagree about a stripped value again.

/** Strip leading/trailing whitespace exactly as Python's str.strip(). */
export function stripPythonWhitespace(s: string): string {
  return s.replace(
    /^[\t\n\v\f\r \u001c-\u001f\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\t\n\v\f\r \u001c-\u001f\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/g,
    '',
  )
}

/** Normalize a joke text for duplicate identity: trim only (Python strip). */
export function normalizeJokeText(jokeText: string): string {
  return stripPythonWhitespace(jokeText)
}

/**
 * Ask the v5 contract directly whether this joke text is already
 * recorded, via the is_duplicate view (text only). One read-only call
 * (no signature, no fee) that does not fetch the board at all — this is
 * the primary guard path. Returns null when the view cannot be read, so
 * the caller can fall back to the board scan instead of guessing.
 */
export async function isDuplicateOnChain(
  jokeText: string,
): Promise<boolean | null> {
  const text = normalizeJokeText(jokeText)
  try {
    return toBool(await read('is_duplicate', [text]))
  } catch {
    return null
  }
}

/**
 * Find an already-recorded joke with the same text (any submitter, any
 * name/symbol), or null. Reads the board list (single get_jokes call);
 * it drops the hidden RST test records, but those live on the v2
 * contract, not v5, and the contract check below is the source of truth
 * anyway. This is now the fallback / id-lookup path only — the primary
 * guard is isDuplicateOnChain above.
 */
export async function findIdenticalJoke(
  jokeText: string,
): Promise<Joke | null> {
  const wantText = normalizeJokeText(jokeText)
  try {
    const jokes = await fetchJokes()
    return jokes.find((j) => stripPythonWhitespace(j.text) === wantText) ?? null
  } catch {
    return null // read failed: do not block the submit on a guard read
  }
}

/**
 * The duplicate guard: confirm via the contract's is_duplicate view
 * first, and only look up the existing record (for the notice link)
 * when the contract confirms a duplicate. If the view cannot be read,
 * fall back to the board scan. `confirmed` is true exactly when a
 * duplicate is known to exist — even when the record lookup returns
 * null, the submit must still be blocked, with a link-less notice.
 */
export async function findDuplicate(
  jokeText: string,
): Promise<{ confirmed: boolean; joke: Joke | null }> {
  const onChain = await isDuplicateOnChain(jokeText)
  if (onChain === true) {
    // Confirmed by the contract; the scan below runs only in this
    // confirmed-duplicate case, to find the id for the notice link.
    return {
      confirmed: true,
      joke: await findIdenticalJoke(jokeText),
    }
  }
  if (onChain === false) return { confirmed: false, joke: null }
  // View unreadable: fall back to the board scan.
  const joke = await findIdenticalJoke(jokeText)
  return { confirmed: joke !== null, joke }
}

export function isDuplicateSubmission(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e)
  return /DUPLICATE_SUBMISSION|identical joke already submitted/i.test(msg)
}

/** Existing joke id embedded in a DUPLICATE_SUBMISSION error, if any. */
export function duplicateJokeIdFromError(e: unknown): number | null {
  const msg = e instanceof Error ? e.message : String(e)
  const m = msg.match(/existing joke id (\d+)/)
  return m ? Number(m[1]) : null
}

function duplicateError(existing: Joke | null): Error {
  return new Error(
    existing
      ? `DUPLICATE_SUBMISSION: identical joke already submitted (existing joke id ${existing.id}). See the existing joke instead of submitting it again.`
      : 'DUPLICATE_SUBMISSION: identical joke already submitted. See the existing joke instead of submitting it again.',
  )
}

/**
 * The read-back identity predicate, shared by the submit poll and by
 * retry-confirmation: a stored record is OUR joke exactly when its text,
 * name and symbol — all compared after the Python strip, exactly as the
 * contract stores them — equal the submitted values AND, when the record
 * carries a submitter, that submitter is our wallet. A record with a
 * different non-empty submitter never matches.
 */
export function matchesSubmittedJoke(
  j: Joke,
  wantText: string,
  wantName: string,
  wantSymbol: string,
  wantSubmitter: string,
): boolean {
  if (!j.text) return false
  if (
    stripPythonWhitespace(j.text) !== stripPythonWhitespace(wantText) ||
    stripPythonWhitespace(j.name) !== stripPythonWhitespace(wantName) ||
    stripPythonWhitespace(j.symbol) !== stripPythonWhitespace(wantSymbol)
  ) {
    return false
  }
  const submitter = (j.submitter ?? '').trim().toLowerCase()
  return !submitter || submitter === wantSubmitter
}

/**
 * Retry a read-back confirmation after a READBACK_TIMEOUT: scan the whole
 * board once for our submitted joke (same identity rule as the submit
 * poll). Returns the joke if it is now readable, else null. This is a
 * confirmation only — it never resubmits, so it can never create a
 * duplicate of a joke that was already saved.
 */
export async function findMySubmittedJoke(
  w: WriteAccount,
  jokeText: string,
  tokenName: string,
  tokenSymbol: string,
): Promise<Joke | null> {
  const wantText = stripPythonWhitespace(jokeText)
  const wantName = stripPythonWhitespace(tokenName)
  const wantSymbol = stripPythonWhitespace(tokenSymbol)
  const wantSubmitter = w.address.trim().toLowerCase()
  let count: number
  try {
    count = await fetchJokeCount()
  } catch {
    return null
  }
  for (let id = 0; id < count; id++) {
    let j: Joke
    try {
      j = await fetchJoke(id)
    } catch {
      continue
    }
    if (matchesSubmittedJoke(j, wantText, wantName, wantSymbol, wantSubmitter)) {
      return j
    }
  }
  return null
}

// --- High-level actions -----------------------------------------------------

export async function submitJoke(
  w: WriteAccount,
  jokeText: string,
  tokenName: string,
  tokenSymbol: string,
  onProgress?: (p: TxProgress) => void,
): Promise<{ hash: string; joke: Joke }> {
  // Normalize once, up front, with the Python strip: the values sent to
  // the contract, the lock key, the duplicate guard, and the read-back
  // match below all use these — never the raw inputs. (A leading U+0085
  // in the raw text would otherwise be stripped by the contract on
  // storage but survive in every frontend comparison.)
  jokeText = stripPythonWhitespace(jokeText)
  tokenName = stripPythonWhitespace(tokenName)
  tokenSymbol = stripPythonWhitespace(tokenSymbol)
  // Layer 1 — serialize identical submits across tabs. `before` is
  // snapshotted AFTER the lock is held (or the wait gives up), so a tab
  // that waited sees the other tab's joke already appended and its scan
  // range starts past it. The lock is released in the finally below, on
  // success and on every throw, and expires after 5 minutes even if a
  // tab crashes mid-submit.
  const lockKey = submitLockKey(w.address, jokeText, tokenName, tokenSymbol)
  let lockToken = tryAcquireSubmitLock(lockKey)
  if (lockToken === null) {
    await waitForSubmitLock(lockKey, onProgress)
    lockToken = tryAcquireSubmitLock(lockKey)
    // Still held after the wait: proceed anyway rather than hang
    // forever; the claim registry below is the backstop.
  }
  try {
    // v5 duplicate guard (UX only): if this joke text is already
    // recorded, block BEFORE the wallet prompt, so the user pays no fee
    // and signs nothing. The guard asks the contract's is_duplicate
    // view first (one read, no board fetch); the board scan is only a
    // fallback when the view cannot be read. The contract remains the
    // source of truth for duplicates this browser has not seen (another
    // wallet, another device) — see the revert handling below.
    const already = await findDuplicate(jokeText)
    if (already.confirmed) throw duplicateError(already.joke)
    const before = await fetchJokeCount().catch(() => 0)
    let hash: string
    try {
      ;({ hash } = await writeAndFinalize(
        w,
        'submit_joke',
        [jokeText, tokenName, tokenSymbol],
        { onProgress },
      ))
    } catch (e) {
      // A duplicate the pre-submit guard could not see (submitted from
      // another wallet/device after our guard read, or while this
      // browser was offline) surfaces here as a contract revert: the
      // duplicate check runs before any judging, so the tx finishes
      // with an error. Confirm against the board and report it as a
      // duplicate with a link, not as a generic failure — and never as
      // a consensus failure, which means something else entirely.
      const msg = e instanceof Error ? e.message : String(e)
      if (
        /identical joke already submitted/i.test(msg) ||
        /FINISHED_WITH_ERROR/i.test(msg)
      ) {
        const dup = await findDuplicate(jokeText)
        if (dup.confirmed) throw duplicateError(dup.joke)
      }
      throw e
    }
  onProgress?.({
    phase: 'reading-back',
    hash,
    note: 'Finalized. Reading back the LLM verdict from the contract…',
  })
  // Read-back identity rule: submit_joke returns the joke id on-chain
  // (joke_id = len(self.jokes) before append), but a write only returns
  // the tx hash — and the finalized decision/receipt exposes no return
  // value (GenLayerTransaction has no return/output field; txDataDecoded
  // is the call inputs, eqBlocksOutputs is opaque), so the id cannot be
  // recovered from the tx. Identify OUR joke by scanning the RAW records
  // only: every id in [before, currentCount) is read with fetchJoke(id)
  // and must match the submitted text, name and symbol (trimmed, exactly
  // as the contract stores them) AND, when the record carries a
  // submitter, that submitter must be our wallet. A record in range with
  // a different non-empty submitter never matches.
  // The filtered board list (fetchJokes) must NEVER be used here: it
  // drops hidden RST test records, so its length is raw-1 and a length
  // comparison would report an accepted submission as unsaved, and a
  // concurrent submission from another user could satisfy a length check
  // or be returned as a fallback while our joke is not there yet.
  // Neighbouring case: the tx finalized successfully but no matching
  // record appears in the range after polling. That is a READ-BACK
  // TIMEOUT, not a consensus failure: the validators agreed (the tx did
  // not finalize UNDETERMINED — that case throws CONSENSUS_FAILED in
  // writeAndFinalize above), so the joke may already be saved and only
  // the confirmation is missing. Report it as its own failure so the UI
  // never tells the user the joke "was not saved" for a submission that
  // succeeded, and never invites a blind resubmit that the duplicate
  // rule would reject.
  const wantText = stripPythonWhitespace(jokeText)
  const wantName = stripPythonWhitespace(tokenName)
  const wantSymbol = stripPythonWhitespace(tokenSymbol)
  const wantSubmitter = w.address.trim().toLowerCase()
  const findMine = async (): Promise<Joke | null> => {
    let count: number
    try {
      count = await fetchJokeCount()
    } catch {
      return null
    }
    for (let id = before; id < count; id++) {
      let j: Joke
      try {
        j = await fetchJoke(id)
      } catch {
        continue // transient read error for one id: skip it, keep polling
      }
      if (!j.text) continue // empty/zero record: not readable yet, not a match
      if (!matchesSubmittedJoke(j, wantText, wantName, wantSymbol, wantSubmitter)) {
        continue
      }
      // Layer 2 — claim registry backstop: skip an id another tx already
      // claimed, so two identical concurrent submits never return the
      // same first id even if the lock above was bypassed (wait expired,
      // storage unavailable in one tab, or a stale lock).
      if (isClaimedByOther(j.id, hash)) continue
      return j
    }
    return null
  }
  let joke: Joke | null
  try {
    joke = await pollUntil(findMine, (j) => j !== null, {
      onTick: () =>
        onProgress?.({
          phase: 'reading-back',
          hash,
          note: 'Finalized. Reading back the LLM verdict from the contract…',
        }),
    })
  } catch {
    throw new Error(
      `READBACK_TIMEOUT: the submit transaction finalized (${hash}) but the joke could not be confirmed on the board after polling. It may already be saved — check the board before submitting again.`,
    )
  }
  if (!joke) {
    // Unreachable: pollUntil only returns when the check passed.
    throw new Error(
      `READBACK_TIMEOUT: the submit transaction finalized (${hash}) but the joke could not be confirmed on the board after polling. It may already be saved — check the board before submitting again.`,
    )
  }
  // Claim the id we are about to return under our tx hash, so a
  // concurrent identical submit in another tab skips it. If another tab
  // claimed it in the tiny window between our scan and this claim,
  // re-scan once for the next unclaimed match (findMine now skips the
  // claimed id). If that also finds nothing, keep the scanned joke
  // rather than misreporting a joke that does exist as a failure.
  let claimedJoke = joke
  for (let attempt = 0; attempt < 3; attempt++) {
    if (claimJokeId(claimedJoke.id, hash)) break
    let next: Joke | null = null
    try {
      next = await pollUntil(findMine, (j) => j !== null, {
        timeoutMs: 30_000,
        onTick: () =>
          onProgress?.({
            phase: 'reading-back',
            hash,
            note: 'Finalized. Reading back the LLM verdict from the contract…',
          }),
      })
    } catch {
      next = null
    }
    if (next === null) break
    claimedJoke = next
  }
  onProgress?.({ phase: 'confirmed', hash, note: 'Verdict is on-chain.' })
  return { hash, joke: claimedJoke }
  } finally {
    if (lockToken !== null) releaseSubmitLock(lockKey, lockToken)
  }
}

/** True when the connected wallet is the joke's submitter — the only
 * wallet allowed to launch its token (v5 rule). Addresses are compared
 * case-insensitively; an empty submitter never matches. */
export function isSubmitter(
  address: string | undefined | null,
  joke: { submitter: string },
): boolean {
  const a = (address ?? '').trim().toLowerCase()
  const s = (joke.submitter ?? '').trim().toLowerCase()
  return a !== '' && s !== '' && a === s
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
): Promise<{ hash: string; balance: bigint }> {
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
  // The poll below only waits for the read to catch up with the
  // finalized write — it is NOT a fill measurement. A balance delta
  // between before and after is not this transaction's fill: another
  // tab (or device) trading the same token in between would be counted
  // in it. The settled fill of this transaction is not observable from
  // the receipt (genlayer-js 2.2.0 exposes no return value, output, or
  // logs on GenLayerTransaction), so callers must report the write
  // confirmation plus a fresh current-balance snapshot — never a delta.
  await pollUntil(
    () => fetchBalance(w.address, jokeId),
    (bal) => bal > before,
    { onTick: () => onProgress?.({ phase: 'reading-back', hash, note: 'Finalized. Reading back your new token balance…' }) },
  ).catch(() => undefined) // balance read-back is best-effort; receipt is truth
  const balance = await fetchBalance(w.address, jokeId).catch(() => 0n)
  onProgress?.({ phase: 'confirmed', hash, note: 'Buy confirmed.' })
  return { hash, balance }
}

export async function sellTokens(
  w: WriteAccount,
  jokeId: number,
  tokenAmount: bigint,
  onProgress?: (p: TxProgress) => void,
): Promise<{ hash: string; balance: bigint }> {
  const before = await fetchBalance(w.address, jokeId).catch(() => 0n)
  const { hash } = await writeAndFinalize(w, 'sell', [jokeId, tokenAmount], {
    onProgress,
  })
  onProgress?.({
    phase: 'reading-back',
    hash,
    note: 'Finalized. Reading back your new token balance…',
  })
  // Same rule as buyTokens: the poll only waits for the read to catch
  // up. A balance delta is not this transaction's fill — a concurrent
  // trade from another tab or device would be counted in it — and the
  // receipt carries no return value, so the fill is not observable.
  // Callers report the write confirmation plus a fresh current-balance
  // snapshot, never a delta.
  await pollUntil(
    () => fetchBalance(w.address, jokeId),
    (bal) => bal < before,
    { onTick: () => onProgress?.({ phase: 'reading-back', hash, note: 'Finalized. Reading back your new token balance…' }) },
  ).catch(() => undefined)
  const balance = await fetchBalance(w.address, jokeId).catch(() => 0n)
  onProgress?.({ phase: 'confirmed', hash, note: 'Sell confirmed.' })
  return { hash, balance }
}

/**
 * Confirmation copy for a settled trade. The amounts shown are only
 * ever transaction-specific facts: the GEN this buy sent (the tx value)
 * or the tokens this sell burned (the tx argument — a sell either burns
 * exactly that many tokens or reverts). The token amount a buy minted
 * and the GEN a sell refunded are NOT transaction-specific observables
 * — they depend on the supply at execution time and on no receipt
 * field — so they are never stated here. The balance is a fresh
 * current-balance snapshot, labeled as such, never "you received X
 * from this transaction".
 */
export function buildBuyConfirmation(
  genSentWei: bigint,
  currentBalance: bigint,
  symbol: string,
): string {
  return `Buy confirmed — you sent ${formatGen(genSentWei)} GEN. Your current balance is ${formatTokenCount(currentBalance)} $${symbol}.`
}

export function buildSellConfirmation(
  tokensSold: bigint,
  currentBalance: bigint,
  symbol: string,
): string {
  return `Sell confirmed — you sold ${formatTokenCount(tokensSold)} $${symbol}. Your current balance is ${formatTokenCount(currentBalance)} $${symbol}.`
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

/** Bonding-curve constants, mirroring the contract (see README "Bonding curve"). */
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

/**
 * Short GEN balance for the wallet bar / trade panel: 6 decimals max,
 * trailing zeros trimmed (99.939656 GEN, not 99.939656271724 GEN —
 * the full 12 decimals made a wallet balance look like a raw number).
 * The exact value stays in the `title` tooltip. Prices and quotes
 * keep the exact formatGen — never use this for them.
 */
export function formatGenShort(wei: bigint): string {
  const neg = wei < 0n
  const abs = neg ? -wei : wei
  const intPart = abs / 10n ** 18n
  const fracPart = abs % 10n ** 18n
  const intStr = intPart.toLocaleString('en-US')
  if (fracPart === 0n) return `${neg ? '-' : ''}${intStr}`
  const fracStr = fracPart
    .toString()
    .padStart(18, '0')
    .slice(0, 6)
    .replace(/0+$/, '')
  if (fracStr === '') return `${neg ? '-' : ''}${intStr}`
  return `${neg ? '-' : ''}${intStr}.${fracStr}`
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
 * Buy quote — the CONTRACT's exact math (v2, integrated curve):
 *   cost(n) = n*P0 + K*(n*S + n*(n-1)/2)   — the integral of the marginal
 *   price over [S, S+n). The contract mints the largest n with
 *   cost(n) <= genWei and refunds the dust (genWei - cost) immediately.
 * A big buy now pays the rising price INSIDE the trade (intra-trade
 * slippage exists), so 0.1 GEN at supply 0 buys 95,445 tokens, not
 * 100,000. The marginal price moves to priceAt(supply + tokens) after.
 */
export function quoteBuy(
  genWei: bigint,
  supply: bigint,
): {
  tokens: bigint
  cost: bigint
  dust: bigint
  priceBefore: bigint
  priceAfter: bigint
} {
  const priceBefore = priceAt(supply)
  if (genWei <= 0n || priceBefore <= 0n)
    return { tokens: 0n, cost: 0n, dust: genWei, priceBefore, priceAfter: priceBefore }
  const tokens = maxAffordable(supply, genWei)
  const cost = costToBuy(supply, tokens)
  return {
    tokens,
    cost,
    dust: genWei - cost,
    priceBefore,
    priceAfter: priceAt(supply + tokens),
  }
}

/**
 * Sell quote — the CONTRACT's exact math (v2, integrated curve):
 *   refund(n) = n*P0 + K*(n*(S-n) + n*(n-1)/2) — the integral of the
 *   price over [S-n, S). The reserve always equals integral(0..S), so
 *   every partial sell is fully payable and selling all returns the
 *   whole reserve. Callers must check tokenAmount <= supply first.
 */
export function quoteSell(
  tokenAmount: bigint,
  supply: bigint,
): { refund: bigint; priceBefore: bigint; priceAfter: bigint } {
  const priceBefore = priceAt(supply)
  if (tokenAmount <= 0n || tokenAmount > supply)
    return { refund: 0n, priceBefore, priceAfter: priceBefore }
  const priceAfter = priceAt(supply - tokenAmount)
  return { refund: refundForSell(supply, tokenAmount), priceBefore, priceAfter }
}

/** Integral cost of minting n tokens starting at supply S. */
export function costToBuy(supply: bigint, n: bigint): bigint {
  return n * CURVE_P0 + CURVE_K * (n * supply + (n * (n - 1n)) / 2n)
}

/** Integral refund for burning n tokens from supply S (requires 0 < n <= S). */
export function refundForSell(supply: bigint, n: bigint): bigint {
  return n * CURVE_P0 + CURVE_K * (n * (supply - n) + (n * (n - 1n)) / 2n)
}

/** Largest n with costToBuy(supply, n) <= amount — binary search. */
export function maxAffordable(supply: bigint, amount: bigint): bigint {
  let lo = 0n
  let hi = amount / CURVE_P0 + 1n
  for (let i = 0; i < 80; i++) {
    if (lo >= hi) break
    const mid = (lo + hi + 1n) / 2n
    if (costToBuy(supply, mid) <= amount) lo = mid
    else hi = mid - 1n
  }
  return lo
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

/**
 * True when an error is a consensus failure: the validators could not
 * agree on a verdict, so the tx finalized (or was decided UNDETERMINED)
 * with no state change. The submit page uses this to show the dedicated
 * consensus-failed notice with a Try again button instead of the generic
 * "transaction failed" card. Detects both the tagged error thrown by
 * writeAndFinalize / submitJoke and the raw SDK wording.
 */
export function isConsensusFailure(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e)
  return /CONSENSUS_FAILED|UNDETERMINED|MAJORITY_DISAGREE|NONDET_DISAGREE/i.test(msg)
}

/**
 * True when a submit finalized successfully but its record could not be
 * confirmed on the board after polling. This is NOT a consensus failure:
 * the validators agreed, so the joke may already be saved. The submit
 * page shows a distinct notice for it (check the board, retry the
 * confirmation) instead of the consensus-failed notice.
 */
export function isReadbackTimeout(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e)
  return /READBACK_TIMEOUT/i.test(msg)
}

/** Pull the 0x tx hash out of an error message, if one is embedded. */
export function txHashFromError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e)
  return msg.match(/0x[0-9a-fA-F]{64}/)?.[0] ?? ''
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
  if (/READBACK_TIMEOUT/i.test(msg))
    return 'The transaction finalized, but the joke could not be confirmed on the board yet. It may already be saved — check the board before submitting again.'
  if (/timeout|timed out/i.test(msg))
    return 'The network took too long to answer — the transaction may still finalize. Check the explorer before retrying.'
  if (/DUPLICATE_SUBMISSION|identical joke already submitted/i.test(msg))
    return 'This exact joke was already submitted. See the existing joke instead of submitting it again.'
  if (/only the submitter can launch/i.test(msg))
    return 'Only the joke\u2019s submitter can launch this token. Connect with the wallet that submitted it.'
  if (/CONSENSUS_FAILED|UNDETERMINED|MAJORITY_DISAGREE|NONDET_DISAGREE/i.test(msg))
    return 'Consensus failed. The validators could not agree on a verdict, so this joke was not saved. Nothing was charged beyond the submit fee. Try again.'
  return 'Transaction failed — please try again.'
}

export { CHAIN_ID }
