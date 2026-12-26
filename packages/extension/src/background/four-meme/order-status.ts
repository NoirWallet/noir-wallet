import { RHEA_API_URL } from '@/config/intents'
import {
  normalizeOrderStatus,
  readRheaSwapReportRecordId,
  type OrderStatus
} from '@/core/services/rhea-swap/rhea-swap-protocol'
import { FOUR_MEME_BSC_ZEC, FOUR_MEME_BSC_ZEC_DECIMALS } from './origin'
import { getFourMemeRheaJson, postFourMemeRheaJson } from './rhea'
import { parseFourMemeUnits } from './units'
import type { FourMemeDirection } from './store'

export const FOUR_MEME_OMNI_TRADE_REPORT_PATH = '/crosschain/swap/report'
const REPORT_URL = `${RHEA_API_URL}${FOUR_MEME_OMNI_TRADE_REPORT_PATH}`
const ORDER_STATUS_URL = `${RHEA_API_URL}/api/swap/order-status`
const HISTORY_URL = `${RHEA_API_URL}/api/swap/history`
const FOUR_MEME_ZCASH_CHAIN = 'zcash'
const FOUR_MEME_ZCASH_DECIMALS = 8
const FOUR_MEME_OMNI_ROUTER = 'omniTrade'

export interface FourMemeOmniTradeReportInput {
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

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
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
  const sourceDecimals =
    input.direction === 'shield' ? FOUR_MEME_BSC_ZEC_DECIMALS : FOUR_MEME_ZCASH_DECIMALS
  return {
    sender: input.sender,
    recipient: input.recipient,
    from_hash: input.sourceHash,
    from_token: input.direction === 'shield' ? FOUR_MEME_BSC_ZEC : 'zec',
    to_token: input.direction === 'shield' ? 'zec' : FOUR_MEME_BSC_ZEC,
    // Shield and Unshield report the deposit address returned by Omni Trade finalize.
    deposit_address: input.depositAddress?.trim() ?? '',
    from_chain: input.direction === 'shield' ? '56' : FOUR_MEME_ZCASH_CHAIN,
    to_chain: input.direction === 'shield' ? FOUR_MEME_ZCASH_CHAIN : '56',
    is_cross_chain: true,
    ...(input.amount ? { amount_in: parseFourMemeUnits(input.amount, sourceDecimals) } : {}),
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

async function readFourMemeOmniTradeHistoryRecordIdBySender(
  sender: string,
  sourceHash: string
): Promise<string | undefined> {
  const url = new URL(HISTORY_URL)
  url.searchParams.set('sender', sender)
  url.searchParams.set('page_number', '1')
  url.searchParams.set('page_size', '20')
  const data = await getFourMemeRheaJson(url.toString(), 'Privacy Mode status is unavailable.')
  return readFourMemeOmniTradeHistoryRecordId(data, sourceHash)
}

/** Register the source transaction so Omni Trade can track delivery. */
export async function reportFourMemeOmniTrade(
  input: FourMemeOmniTradeReportInput
): Promise<string | undefined> {
  const data = await postFourMemeRheaJson(
    REPORT_URL,
    fourMemeOmniTradeReportBody(input),
    'Privacy Mode status is unavailable.'
  )
  const recordId = readFourMemeOmniTradeReportRecordId(data)
  if (recordId) return recordId
  // Shield BSC -> Zcash currently returns data: null even after the record is stored.
  return readFourMemeOmniTradeHistoryRecordIdBySender(input.sender, input.sourceHash)
}

/** Read the Omni Trade delivery status for a reported four.meme swap. */
export async function readFourMemeOmniTradeStatus(recordId: string): Promise<OrderStatus> {
  const url = new URL(ORDER_STATUS_URL)
  url.searchParams.set('recordId', recordId)
  url.searchParams.set('router', FOUR_MEME_OMNI_ROUTER)
  const data = await getFourMemeRheaJson(url.toString(), 'Privacy Mode status is unavailable.')
  const record = asRecord(data)
  return normalizeOrderStatus(record ?? {})
}

export function isFourMemeOmniTradeFailed(status: OrderStatus): boolean {
  return status === 'failed' || status === 'refunded' || status === 'expired'
}
