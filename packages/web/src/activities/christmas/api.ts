import { shieldScratchApiBase } from '../config'

const DECIMAL = /^(?:0|[1-9]\d*)(?:\.\d+)?$/
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/
const BSC_TX_HASH = /^0x[0-9a-fA-F]{64}$/
const CAMPAIGN_STATUSES = ['UPCOMING', 'ACTIVE', 'ENDED'] as const
const CODE_STATUSES = ['LOCKED', 'READY', 'SCRATCHED', 'EXPIRED'] as const
const CODE_SOURCES = ['SHIELD', 'BONUS'] as const
const PAYOUT_STATUSES = ['PENDING', 'SENDING', 'SUCCESS', 'FAILED'] as const
const CODES_PAGE_SIZE = 100
const WINNERS_PAGE_SIZE = 20
const MASKED_ADDRESS = /^0x[0-9a-fA-F]+\.\.\.[0-9a-fA-F]+$/

export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number]
export type ScratchCodeStatus = (typeof CODE_STATUSES)[number]
export type ScratchCodeSource = (typeof CODE_SOURCES)[number]
export type PayoutStatus = (typeof PAYOUT_STATUSES)[number]

export interface ScratchPrize {
  readonly tier: string
  readonly amount: string
  readonly slots: number
  readonly max_winners: number
  readonly revealed_count: number
}

export interface ScratchCampaign {
  readonly id: number
  readonly name: string
  readonly status: CampaignStatus
  readonly start_time: number
  readonly end_time: number
  readonly unit_usd: string
  readonly tolerance_usd: string
  readonly denom: number
  readonly seed_commitment: string
  readonly total_codes: number
  readonly prizes: readonly ScratchPrize[]
}

export type ScratchCode =
  | {
      readonly code: string
      readonly status: 'LOCKED' | 'READY' | 'EXPIRED'
      readonly source: ScratchCodeSource
    }
  | {
      readonly code: string
      readonly status: 'SCRATCHED'
      readonly source: ScratchCodeSource
      readonly prize_tier: 'NONE'
      readonly scratched_at: number
    }
  | {
      readonly code: string
      readonly status: 'SCRATCHED'
      readonly source: ScratchCodeSource
      readonly prize_tier: string
      readonly reward_amount: string
      readonly payout_status: PayoutStatus
      readonly scratched_at: number
      readonly tx_hash?: string
    }

export interface CodesSnapshot {
  readonly unlocked: boolean
  readonly total: number
  readonly list: readonly ScratchCode[]
}

export interface ScratchWinner {
  readonly wallet_address: string
  readonly prize_tier: string
  readonly reward_amount: string
  readonly scratched_at: number
  readonly payout_status: PayoutStatus
}

export interface WinnersSnapshot {
  readonly total: number
  readonly list: readonly ScratchWinner[]
}

export interface ScratchResult {
  readonly list: readonly ScratchCode[]
  readonly remaining: number
}

export class ShieldScratchApiError extends Error {
  readonly code: number
  readonly detail: string | null

  constructor(code: number, detail?: string | null) {
    super(messageForError(code, detail ?? null))
    this.name = 'ShieldScratchApiError'
    this.code = code
    this.detail = safeDetail(detail ?? null)
  }
}

export function campaignFromUnknown(value: unknown): ScratchCampaign | null {
  try {
    return parseCampaign(value)
  } catch {
    return null
  }
}

export function winnersFromUnknown(value: unknown): readonly ScratchWinner[] | null {
  try {
    if (!Array.isArray(value)) return null
    return value.map(parseWinner)
  } catch {
    return null
  }
}

export async function getCampaign(
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch
): Promise<ScratchCampaign | null> {
  try {
    const data = await call(endpoint('/campaign'), { method: 'GET', signal }, fetcher)
    if (data === null || data === undefined) return null
    return parseCampaign(data)
  } catch (error) {
    if (error instanceof ShieldScratchApiError && error.code === 4004) return null
    throw error
  }
}

export async function getWinners(
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch
): Promise<WinnersSnapshot> {
  try {
    const params = new URLSearchParams({
      page_size: String(WINNERS_PAGE_SIZE),
      page_number: '1'
    })
    const data = await call(
      `${endpoint('/winners')}?${params.toString()}`,
      { method: 'GET', signal },
      fetcher
    )
    return parseWinnersPage(data)
  } catch (error) {
    if (error instanceof ShieldScratchApiError && error.code === 4004) {
      return { total: 0, list: [] }
    }
    throw error
  }
}

export async function getCodes(
  walletAddress: string,
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch
): Promise<CodesSnapshot> {
  assertWalletAddress(walletAddress)
  const list: ScratchCode[] = []
  let unlocked = false
  let total = 0
  let pageNumber = 1
  while (true) {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError')
    const page = await getCodesPage(walletAddress, pageNumber, signal, fetcher)
    unlocked = page.unlocked
    total = page.total
    if (page.page_number !== pageNumber) invalidResponse()
    list.push(...page.list)
    if (list.length >= total || page.list.length === 0) {
      return { unlocked, total, list }
    }
    pageNumber += 1
  }
}

export async function unlockCodes(
  walletAddress: string,
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch
): Promise<void> {
  assertWalletAddress(walletAddress)
  await call(
    endpoint('/unlock'),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ wallet_address: walletAddress }),
      signal
    },
    fetcher
  )
}

export async function scratchCode(
  walletAddress: string,
  code: string,
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch
): Promise<ScratchResult> {
  assertWalletAddress(walletAddress)
  if (code.length === 0) throw new Error('The scratch card is not valid.')
  const data = await call(
    endpoint('/scratch'),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ wallet_address: walletAddress, code }),
      signal
    },
    fetcher
  )
  return parseScratchResult(data)
}

export async function scratchAll(
  walletAddress: string,
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch
): Promise<ScratchResult> {
  assertWalletAddress(walletAddress)
  const list: ScratchCode[] = []
  let remaining = 0
  while (true) {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError')
    const data = await call(
      endpoint('/scratch'),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ wallet_address: walletAddress, all: true }),
        signal
      },
      fetcher
    )
    const page = parseScratchResult(data)
    list.push(...page.list)
    if (page.remaining <= 0) return { list, remaining: 0 }
    if (page.list.length === 0 || (page.remaining >= remaining && remaining !== 0)) {
      invalidResponse()
    }
    remaining = page.remaining
  }
}

interface CodesPage {
  readonly unlocked: boolean
  readonly total: number
  readonly page_number: number
  readonly list: readonly ScratchCode[]
}

async function getCodesPage(
  walletAddress: string,
  pageNumber: number,
  signal: AbortSignal | undefined,
  fetcher: typeof fetch
): Promise<CodesPage> {
  const params = new URLSearchParams({
    wallet_address: walletAddress,
    page_size: String(CODES_PAGE_SIZE),
    page_number: String(pageNumber)
  })
  const data = await call(
    `${endpoint('/codes')}?${params.toString()}`,
    { method: 'GET', signal },
    fetcher
  )
  return parseCodesPage(data)
}

function endpoint(path: string): string {
  return `${shieldScratchApiBase()}${path}`
}

function assertWalletAddress(walletAddress: string): void {
  if (!EVM_ADDRESS.test(walletAddress)) throw new Error('The wallet address is not valid.')
}

async function call(url: string, init: RequestInit, fetcher: typeof fetch): Promise<unknown> {
  let response: Response
  try {
    response = await fetcher(url, {
      ...init,
      headers: {
        Accept: 'application/json',
        ...headersOf(init.headers)
      },
      cache: 'no-store'
    })
  } catch (error) {
    if (isAbortError(error)) throw error
    throw new Error('Shield & Scratch could not be reached.')
  }
  return readData(response)
}

async function readData(response: Response): Promise<unknown> {
  let body: unknown
  try {
    body = await response.json()
  } catch {
    if (response.status === 429) throw new ShieldScratchApiError(429, 'Too many requests')
    if (response.status >= 500) throw new Error('Shield & Scratch is temporarily unavailable.')
    throw new Error('Shield & Scratch returned an unreadable response.')
  }
  // Business failures are often returned with HTTP 200.
  if (!isRecord(body) || !isInteger(body.code)) {
    if (response.status === 429) throw new ShieldScratchApiError(429, 'Too many requests')
    if (response.status >= 500) throw new Error('Shield & Scratch is temporarily unavailable.')
    invalidResponse()
  }
  if (body.code !== 0) {
    const detail = typeof body.message === 'string' ? body.message : null
    throw new ShieldScratchApiError(body.code, detail)
  }
  if (!('data' in body)) invalidResponse()
  return body.data
}

function parseCampaign(value: unknown): ScratchCampaign {
  if (!isRecord(value) || !isCampaignStatus(value.status) || !Array.isArray(value.prizes)) {
    invalidResponse()
  }
  return {
    id: integerField(value.id, 0),
    name: textField(value.name, 256),
    status: value.status,
    start_time: integerField(value.start_time, 0),
    end_time: integerField(value.end_time, 0),
    unit_usd: decimalField(value.unit_usd),
    tolerance_usd: decimalField(value.tolerance_usd),
    denom: integerField(value.denom, 1),
    seed_commitment: textField(value.seed_commitment, 256),
    total_codes: integerField(value.total_codes, 0),
    prizes: value.prizes.map(parsePrize)
  }
}

function parseWinnersPage(data: unknown): WinnersSnapshot {
  if (!isRecord(data) || !Array.isArray(data.list)) invalidResponse()
  return {
    total: integerField(data.total, 0),
    list: data.list.map(parseWinner)
  }
}

function parseWinner(value: unknown): ScratchWinner {
  if (!isRecord(value) || !isPayoutStatus(value.payout_status)) invalidResponse()
  const wallet_address = textField(value.wallet_address, 32)
  if (!MASKED_ADDRESS.test(wallet_address)) invalidResponse()
  return {
    wallet_address,
    prize_tier: textField(value.prize_tier, 64),
    reward_amount: decimalField(value.reward_amount),
    scratched_at: integerField(value.scratched_at, 0),
    payout_status: value.payout_status
  }
}

function parsePrize(value: unknown): ScratchPrize {
  if (!isRecord(value)) invalidResponse()
  return {
    tier: textField(value.tier, 64),
    amount: decimalField(value.amount),
    slots: integerField(value.slots, 0),
    max_winners: integerField(value.max_winners, 0),
    revealed_count: integerField(value.revealed_count, 0)
  }
}

function parseCodesPage(data: unknown): CodesPage {
  if (!isRecord(data) || typeof data.unlocked !== 'boolean' || !Array.isArray(data.list)) {
    invalidResponse()
  }
  return {
    unlocked: data.unlocked,
    total: integerField(data.total, 0),
    page_number: integerField(data.page_number, 1),
    list: data.list.map(parseCode)
  }
}

function parseScratchResult(data: unknown): ScratchResult {
  if (!isRecord(data) || !Array.isArray(data.list)) invalidResponse()
  return {
    list: data.list.map(parseCode),
    remaining: integerField(data.remaining, 0)
  }
}

function parseCode(value: unknown): ScratchCode {
  if (!isRecord(value) || !isCodeStatus(value.status) || !isCodeSource(value.source)) {
    invalidResponse()
  }
  const code = textField(value.code, 64)
  if (value.status !== 'SCRATCHED') {
    return { code, status: value.status, source: value.source }
  }
  const scratched_at = integerField(value.scratched_at, 0)
  if (value.prize_tier === 'NONE') {
    return {
      code,
      status: 'SCRATCHED',
      source: value.source,
      prize_tier: 'NONE',
      scratched_at
    }
  }
  if (typeof value.prize_tier !== 'string' || value.prize_tier.length === 0) invalidResponse()
  if (!isPayoutStatus(value.payout_status)) invalidResponse()
  const win: {
    code: string
    status: 'SCRATCHED'
    source: ScratchCodeSource
    prize_tier: string
    reward_amount: string
    payout_status: PayoutStatus
    scratched_at: number
    tx_hash?: string
  } = {
    code,
    status: 'SCRATCHED',
    source: value.source,
    prize_tier: value.prize_tier,
    reward_amount: decimalField(value.reward_amount),
    payout_status: value.payout_status,
    scratched_at
  }
  if (typeof value.tx_hash === 'string' && BSC_TX_HASH.test(value.tx_hash)) {
    win.tx_hash = value.tx_hash
  }
  return win
}

function messageForError(code: number, detail: string | null): string {
  const text = detail?.trim() ?? ''
  switch (text) {
    case 'wallet_address must be a valid EVM address':
      return 'The wallet address is not valid.'
    case 'post_url must be an X post link':
      return 'Enter a valid X post link.'
    case 'campaign is not active':
      return 'This campaign is not active.'
    case 'wallet has no eligible codes':
      return 'This wallet has no eligible scratch cards.'
    case 'post not found or not public':
      return 'The post was not found or is not public.'
    case 'wallet is not unlocked':
      return 'Unlock your scratch cards before scratching.'
    case 'provide either code or all':
      return 'The request is not valid.'
    case 'post or X account has already been used':
      return 'This post or X account has already been used.'
    case 'code does not exist':
      return 'This scratch card does not exist.'
    case 'campaign does not exist':
      return 'No campaign is available right now.'
    case 'post verification is temporarily unavailable':
      return 'Post verification is temporarily unavailable.'
    case 'campaign is temporarily unavailable':
      return 'The campaign is temporarily unavailable.'
    case 'Too many requests':
      return 'Too many requests. Try again in a moment.'
    default:
      break
  }
  switch (code) {
    case -400:
      return 'The request is not valid.'
    case -500:
      return 'Shield & Scratch is temporarily unavailable.'
    case 2004:
      return 'This post or X account has already been used.'
    case 4004:
      return 'This record does not exist.'
    case 429:
      return 'Too many requests. Try again in a moment.'
    default:
      return 'Shield & Scratch could not complete this request.'
  }
}

function safeDetail(detail: string | null): string | null {
  if (detail === null) return null
  const trimmed = detail.trim()
  if (trimmed.length === 0 || trimmed.length > 300) return null
  if (/0x[0-9a-fA-F]{64,}/.test(trimmed)) return null
  return trimmed
}

function headersOf(headers: HeadersInit | undefined): Record<string, string> {
  if (headers === undefined) return {}
  if (headers instanceof Headers) {
    const record: Record<string, string> = {}
    headers.forEach((value, key) => {
      record[key] = value
    })
    return record
  }
  if (Array.isArray(headers)) return Object.fromEntries(headers)
  return { ...headers }
}

function invalidResponse(): never {
  throw new Error('Shield & Scratch returned an invalid response.')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value)
}

function isSafeInt(value: unknown, min: number): value is number {
  return isInteger(value) && Number.isSafeInteger(value) && value >= min
}

function integerField(value: unknown, min: number): number {
  if (!isSafeInt(value, min)) invalidResponse()
  return value
}

function textField(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max) invalidResponse()
  return value
}

function decimalField(value: unknown): string {
  if (typeof value !== 'string' || value.length > 128 || !DECIMAL.test(value)) invalidResponse()
  return value
}

function isCampaignStatus(value: unknown): value is CampaignStatus {
  return typeof value === 'string' && CAMPAIGN_STATUSES.some(status => status === value)
}

function isCodeStatus(value: unknown): value is ScratchCodeStatus {
  return typeof value === 'string' && CODE_STATUSES.some(status => status === value)
}

function isCodeSource(value: unknown): value is ScratchCodeSource {
  return typeof value === 'string' && CODE_SOURCES.some(source => source === value)
}

function isPayoutStatus(value: unknown): value is PayoutStatus {
  return typeof value === 'string' && PAYOUT_STATUSES.some(status => status === value)
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}
