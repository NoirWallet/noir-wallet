import { asRecord } from '@/lib/record'
import { RHEA_API_URL } from '@/config/intents'
import {
  normalizeOrderStatus,
  readRheaSwapReportRecordId,
  type OrderStatus
} from '@/services/clients/crosschain-dex/protocol'
import { readFourMemeMcaAccountId } from './mca-lookup'
import {
  fourMemeParticipants,
  fourMemeRoute,
  getFourMemeRheaJson,
  postFourMemeRheaJson
} from './rhea'
import { parseFourMemeUnits } from '@/core/dapp/four-meme/units'
import type { FourMemeDirection } from '@/core/dapp/four-meme/params'

export const FOUR_MEME_OMNI_TRADE_REPORT_PATH = '/crosschain/swap/report'
const REPORT_URL = `${RHEA_API_URL}${FOUR_MEME_OMNI_TRADE_REPORT_PATH}`
const ORDER_STATUS_URL = `${RHEA_API_URL}/api/swap/order-status`
const HISTORY_URL = `${RHEA_API_URL}/api/swap/history`
const FOUR_MEME_OMNI_ROUTER = 'omniTrade'

interface FourMemeOmniTradeReportInput {
  readonly direction: FourMemeDirection
  readonly amount?: string
  readonly sender: string
  readonly recipient: string
  readonly sourceHash: string
  readonly depositAddress?: string
  readonly estimatedOut?: string
  readonly mcaAccountId?: string | null
  readonly quoteId?: string
}

export function fourMemeEstimatedOutRaw(direction: FourMemeDirection, estimatedReceived?: string) {
  if (!estimatedReceived) return undefined
  try {
    return parseFourMemeUnits(estimatedReceived, fourMemeRoute(direction).destination.decimals)
  } catch {
    return undefined
  }
}

function isRealQuoteId(quoteId: string | undefined): quoteId is string {
  return typeof quoteId === 'string' && quoteId.length > 0 && !quoteId.startsWith('fourmeme:')
}

function normalizeSourceHash(value: string): string {
  return value.trim().toLowerCase().replace(/^0x/, '')
}

/** Build the Omni Trade report that registers a four.meme Shield or Unshield. */
export function fourMemeOmniTradeReportBody(
  input: FourMemeOmniTradeReportInput
): Record<string, unknown> {
  const { source, destination } = fourMemeRoute(input.direction)
  return {
    sender: input.sender,
    recipient: input.recipient,
    from_hash: input.sourceHash,
    from_token: source.token,
    to_token: destination.token,
    // Shield and Unshield report the deposit address returned by Omni Trade finalize.
    deposit_address: input.depositAddress?.trim() ?? '',
    from_chain: source.chain,
    to_chain: destination.chain,
    is_cross_chain: true,
    ...(input.amount ? { amount_in: parseFourMemeUnits(input.amount, source.decimals) } : {}),
    ...(input.estimatedOut ? { estimated_out: input.estimatedOut } : {}),
    router: FOUR_MEME_OMNI_ROUTER,
    tx_type: 'cross-chain',
    confidentiality: 'basic',
    omniTradeConfidentiality: 'basic',
    ...(input.mcaAccountId ? { multi_addr: input.mcaAccountId } : {}),
    ...(isRealQuoteId(input.quoteId) ? { swapId: input.quoteId } : {})
  }
}

/** Read the Omni Trade record id from a report response. */
export function readFourMemeOmniTradeReportRecordId(data: unknown): string | undefined {
  const record = asRecord(data)
  return (
    readRheaSwapReportRecordId(record?.id) ??
    readRheaSwapReportRecordId(record?.recordId) ??
    readRheaSwapReportRecordId(data)
  )
}

/** Match a reported source hash against a Rhea history page. */
export function readFourMemeOmniTradeHistoryRecordId(
  data: unknown,
  sourceHash: string
): string | undefined {
  const page = asRecord(data)
  const records = Array.isArray(page?.record_list) ? page.record_list : []
  const expected = normalizeSourceHash(sourceHash)
  if (!expected) return undefined
  for (const item of records) {
    const record = asRecord(item)
    const fromHash = typeof record?.from_hash === 'string' ? record.from_hash : ''
    if (normalizeSourceHash(fromHash) !== expected) continue
    const recordId = readRheaSwapReportRecordId(record?.id)
    if (recordId) return recordId
  }
  return undefined
}

export interface FourMemeHistoryCursor {
  readonly firstId: string
  readonly nextPage: number
}

async function readFourMemeOmniTradeHistoryRecordIdBySender(
  sender: string,
  sourceHash: string,
  cursor?: FourMemeHistoryCursor
): Promise<string | FourMemeHistoryCursor | undefined> {
  const url = new URL(HISTORY_URL)
  url.searchParams.set('sender', sender)
  const pageSize = 20
  url.searchParams.set('page_size', String(pageSize))
  const unavailable = 'Privacy Mode status is unavailable.'
  const seen = new Set<string>()
  let page = 1
  let firstId = ''
  for (let count = 0; count < 5; count++) {
    url.searchParams.set('page_number', String(page))
    const data = await getFourMemeRheaJson(url.toString(), unavailable)
    const records = asRecord(data)?.record_list
    if (!Array.isArray(records)) throw new Error(unavailable)
    const recordId = readFourMemeOmniTradeHistoryRecordId(data, sourceHash)
    if (recordId || records.length < pageSize) return recordId
    const lastId = readRheaSwapReportRecordId(asRecord(records.at(-1))?.id)
    if (!lastId || seen.has(lastId)) throw new Error(unavailable)
    seen.add(lastId)
    if (page === 1) {
      firstId = readRheaSwapReportRecordId(asRecord(records[0])?.id) ?? ''
      if (!firstId) throw new Error(unavailable)
      page = cursor?.firstId === firstId ? cursor.nextPage : 2
    } else {
      page++
    }
  }
  return { firstId, nextPage: page }
}

/** Register the source transaction so Omni Trade can track delivery. */
export async function reportFourMemeOmniTrade(
  input: Omit<FourMemeOmniTradeReportInput, 'sender' | 'recipient' | 'mcaAccountId'> & {
    receiving: string
    shielded: string
    recovering: boolean
    historyCursor?: FourMemeHistoryCursor
    saveHistoryCursor: (cursor: FourMemeHistoryCursor) => Promise<unknown>
  }
): Promise<string | undefined> {
  const participants = fourMemeParticipants(input.direction, input.receiving, input.shielded)
  const lookup = async (cursor?: FourMemeHistoryCursor) => {
    const result = await readFourMemeOmniTradeHistoryRecordIdBySender(
      participants.sender,
      input.sourceHash,
      cursor
    )
    if (typeof result === 'object') await input.saveHistoryCursor(result)
    return result
  }
  if (input.recovering) {
    const previous = await lookup(input.historyCursor)
    if (previous) return typeof previous === 'string' ? previous : undefined
  }
  const mcaAccountId = await readFourMemeMcaAccountId(input.receiving).catch(() => null)
  const data = await postFourMemeRheaJson(
    REPORT_URL,
    fourMemeOmniTradeReportBody({ ...input, ...participants, mcaAccountId }),
    'Privacy Mode status is unavailable.'
  )
  const recordId = readFourMemeOmniTradeReportRecordId(data)
  if (recordId) return recordId
  // Shield BSC -> Zcash currently returns data: null even after the record is stored.
  const reported = await lookup()
  return typeof reported === 'string' ? reported : undefined
}

/** Read the Omni Trade delivery status for a reported four.meme swap. */
export async function readFourMemeOmniTradeStatus(recordId: string) {
  const url = new URL(ORDER_STATUS_URL)
  url.searchParams.set('recordId', recordId)
  url.searchParams.set('router', FOUR_MEME_OMNI_ROUTER)
  const data = await getFourMemeRheaJson(url.toString(), 'Privacy Mode status is unavailable.')
  const record = asRecord(data)
  const status = normalizeOrderStatus(record ?? {})
  if (status === 'completed') return 'completed' as const
  return isFourMemeOmniTradeFailed(status) ? ('failed' as const) : undefined
}

export function isFourMemeOmniTradeFailed(status: OrderStatus): boolean {
  return status === 'failed' || status === 'refunded' || status === 'expired'
}
