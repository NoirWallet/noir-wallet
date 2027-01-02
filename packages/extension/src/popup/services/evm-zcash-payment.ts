import { ZEC_DECIMALS } from '@/config/wallet'
import { getResponseErrorMessage } from '@/lib/errors'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'

export type ZcashPaymentSource = 'instant' | 'shielded' | 'transparent'
export type ZcashPaymentProgress =
  | 'sending'
  | 'confirming'
  | 'swapping'
  | 'delivered'
  | 'refunded'
  | 'failed'

export interface EvmZcashPaymentView {
  // The quote being approved. Missing while the selected source cannot cover the payment.
  readonly quoteId: string | null
  readonly purpose: 'payment' | 'funding'
  readonly amount: string
  readonly asset: Readonly<{
    assetId: string
    symbol: string
    blockchain: string
    iconUrl?: string
  }>
  readonly recipient: string
  readonly source: ZcashPaymentSource
  readonly balances: Readonly<{ instant: string | null; shielded: string; transparent: string }>
  readonly zec: string
  readonly usd: number | null
  readonly fee: string | null
  readonly expiresAt: number | null
  readonly chainName: string
  readonly iconChain: string
  readonly progressKey: string
  // The transaction that already paid this request, while the site was closed.
  readonly paidHash: string | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const isRaw = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:0|[1-9]\d{0,77})$/.test(value)
const isText = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 256

export function parseEvmZcashPayment(data: unknown): EvmZcashPaymentView | null {
  if (!isRecord(data) || !isRecord(data.asset) || !isRecord(data.balances)) return null
  const { asset, balances } = data
  if (
    (data.purpose !== 'payment' && data.purpose !== 'funding') ||
    (data.source !== 'instant' && data.source !== 'shielded' && data.source !== 'transparent') ||
    (balances.instant !== undefined && !isRaw(balances.instant)) ||
    !isRaw(data.amountRaw) ||
    !isRaw(data.amountZats) ||
    !isRaw(balances.shielded) ||
    !isRaw(balances.transparent) ||
    (data.quoteId !== undefined && !isText(data.quoteId)) ||
    (data.quoteId === undefined) !== (data.feeZats === undefined) ||
    (data.feeZats !== undefined && !isRaw(data.feeZats)) ||
    (data.expiresAt !== undefined && !Number.isSafeInteger(data.expiresAt)) ||
    typeof data.recipient !== 'string' ||
    !/^0x[0-9a-fA-F]{40}$/.test(data.recipient) ||
    !isText(asset.assetId) ||
    !isText(asset.symbol) ||
    !isText(asset.blockchain) ||
    !Number.isSafeInteger(asset.decimals) ||
    Number(asset.decimals) < 0 ||
    Number(asset.decimals) > 255 ||
    !isText(data.chainName) ||
    !isText(data.iconChain) ||
    !isText(data.progressKey) ||
    (data.paidHash !== undefined &&
      (typeof data.paidHash !== 'string' || !/^0x[0-9a-f]{64}$/.test(data.paidHash)))
  ) {
    return null
  }
  const zec = (raw: string) => formatBaseUnitDecimalAmount(BigInt(raw), ZEC_DECIMALS)
  return Object.freeze({
    quoteId: data.quoteId === undefined ? null : String(data.quoteId),
    purpose: data.purpose,
    amount: formatBaseUnitDecimalAmount(BigInt(data.amountRaw), Number(asset.decimals)),
    asset: {
      assetId: asset.assetId,
      symbol: asset.symbol,
      blockchain: asset.blockchain,
      ...(typeof asset.iconUrl === 'string' && asset.iconUrl.startsWith('https://')
        ? { iconUrl: asset.iconUrl }
        : {})
    },
    recipient: data.recipient,
    source: data.source,
    balances: {
      instant:
        balances.instant === undefined || balances.instant === '0'
          ? null
          : zec(String(balances.instant)),
      shielded: zec(balances.shielded),
      transparent: zec(balances.transparent)
    },
    zec: zec(data.amountZats),
    usd: typeof data.amountUsd === 'number' && data.amountUsd > 0 ? data.amountUsd : null,
    fee: data.feeZats === undefined ? null : zec(data.feeZats),
    expiresAt: data.expiresAt === undefined ? null : Number(data.expiresAt),
    chainName: data.chainName,
    iconChain: data.iconChain,
    progressKey: data.progressKey,
    paidHash: data.paidHash === undefined ? null : String(data.paidHash)
  })
}

export interface ZcashPaymentStatus {
  readonly phase: ZcashPaymentProgress
  readonly quoteId: string | null
  readonly seen: boolean
  readonly startedAt: number
  readonly times: Partial<Readonly<Record<ZcashPaymentProgress, number>>>
  readonly destinationHash: string | null
}

function parseZcashPaymentStatus(value: unknown): ZcashPaymentStatus | null {
  if (!isRecord(value)) return null
  const phases = ['sending', 'confirming', 'swapping', 'delivered', 'refunded', 'failed'] as const
  const phase = phases.find(item => item === value.phase)
  const recorded = isRecord(value.times) ? value.times : {}
  return phase
    ? {
        phase,
        quoteId: typeof value.quoteId === 'string' ? value.quoteId : null,
        seen: value.seen === true,
        startedAt: Number.isSafeInteger(value.createdAt) ? Number(value.createdAt) : Date.now(),
        times: Object.fromEntries(
          phases.flatMap(item => {
            const time = recorded[item]
            return typeof time === 'number' ? [[item, time]] : []
          })
        ),
        destinationHash:
          typeof value.destinationHash === 'string' &&
          /^0x[0-9a-f]{64}$/.test(value.destinationHash)
            ? value.destinationHash
            : null
      }
    : null
}

export async function changeZcashPaymentSource(
  requestId: string,
  source: ZcashPaymentSource
): Promise<Record<string, unknown>> {
  const response: unknown = await chrome.runtime.sendMessage({
    type: 'DAPP_ZEC_SOURCE_CHANGE',
    requestId,
    source
  })
  if (!isRecord(response) || !isRecord(response.data)) {
    throw new Error(getResponseErrorMessage(response) ?? 'This source is unavailable')
  }
  return response.data
}

/** Follows a payment that the Background records, for as long as the window shows it. */
export function watchZcashPayment(
  key: string,
  quoteId: string | null,
  listener: (status: ZcashPaymentStatus) => void
): () => void {
  const read = (value: unknown) => {
    const status = parseZcashPaymentStatus(value)
    // An earlier payment for the same request is stored under the same key.
    if (status?.quoteId === quoteId) listener(status)
  }
  const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === 'local' && key in changes) read(changes[key].newValue)
  }
  chrome.storage.onChanged.addListener(onChanged)
  void chrome.storage.local.get(key).then(values => read(values[key]))
  return () => chrome.storage.onChanged.removeListener(onChanged)
}
