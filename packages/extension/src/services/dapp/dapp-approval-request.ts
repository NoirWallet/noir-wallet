import { isRecord } from '@/lib/record'
import { classifyError, getResponseErrorMessage } from '@/lib/errors'
import { waitForDelayOrAbort, withTimeout } from '@/lib/async-utils'
import { formatBaseUnitDecimalAmount, parseDisplayUnitAmount } from '@/lib/number-format'
import { ZEC_DECIMALS } from '@/config/wallet'
import type { FeeQuote, FeeTier, QuotedFeeEstimate } from '@/config/fee'
import { isFundingSource } from '@/core/zcash/address'
import { marginalFeeForTier } from '@/core/zcash/fee-policy'
import { hasEnoughTransparentBalanceToShield } from '@/core/zcash/shielding'
import type { Network } from '@/types'
import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import type { NetworkFeeTier } from '@/core/transactions/domain'
import { estimateNetworkFeeTierPreviews } from '@/services/send/network-fee-presentation'
import { presentDAppSite } from './dapp-site'

export function canRetryPendingApprovalLoad(error: string): boolean {
  if (/not found|expired|invalid|unsupported|unauthorized|changed|no longer|locked/i.test(error))
    return false
  return classifyError(error).retryable
}

const SUPPORTED_APPROVAL_ACTIONS = [
  'connect',
  'multichainConnect',
  'sendTransaction',
  'signMessage',
  'shieldFunds',
  'exportViewingKey',
  'evmConnect',
  'evmNetwork',
  'evmTransaction',
  'evmPrivateTransfer',
  'evmGasFunding',
  'evmMessage',
  'bitcoinConnect',
  'bitcoinTransaction',
  'bitcoinMessage',
  'solanaConnect',
  'solanaTransaction',
  'solanaMessage',
  'nearConnect',
  'nearTransaction',
  'nearMessage',
  'nearDelegateAction',
  'shieldReceive',
  'shieldTransfer',
  'taskAuthorization',
  'taskFunding',
  'taskKeyExport',
  'workbenchConnect'
] as const

export type DAppApprovalAction = (typeof SUPPORTED_APPROVAL_ACTIONS)[number]

interface DAppApprovalRequestBase {
  readonly id: string
  readonly origin: string
}

export interface ViewingKeyApprovalDetails {
  readonly accountName: string
  readonly faviconPageUrl?: string
}

export type DAppApprovalRequest = DAppApprovalRequestBase &
  (
    | {
        readonly action: 'exportViewingKey'
        readonly data: ViewingKeyApprovalDetails
        readonly network: Network
        readonly walletId: string
        readonly accountId: string
      }
    | {
        readonly action: Exclude<DAppApprovalAction, 'exportViewingKey'>
        readonly data: Record<string, unknown>
        readonly walletId?: string
        readonly accountId?: string
      }
  )

export type PendingApprovalResponse =
  | { readonly status: 'ready'; readonly request: DAppApprovalRequest }
  | { readonly status: 'error'; readonly error: string }

type PendingApprovalLoad =
  | Extract<PendingApprovalResponse, { status: 'ready' }>
  | { readonly status: 'error'; readonly error: string; readonly retryable: boolean }
  | { readonly status: 'transport-error' }

type ApprovalReviewUpdate =
  | { kind: 'network-fee-tier'; feeTier: NetworkFeeTier }
  | { kind: 'evm-approval-amount'; amountRaw: string }
  | { kind: 'evm-fee-selection'; feeSelection: EvmFeeSelection }
  | { kind: 'evm-transfer-privacy'; enabled: boolean }

const approvalReviewMessageTypes = {
  'network-fee-tier': 'DAPP_NETWORK_FEE_TIER_CHANGE',
  'evm-approval-amount': 'DAPP_EVM_APPROVAL_AMOUNT_CHANGE',
  'evm-fee-selection': 'DAPP_EVM_FEE_SELECTION_CHANGE',
  'evm-transfer-privacy': 'DAPP_EVM_TRANSFER_PRIVACY_CHANGE'
} as const

function requestPendingApproval(requestId: string): Promise<unknown> {
  return chrome.runtime.sendMessage({ type: 'GET_PENDING_REQUEST', requestId })
}

export async function loadPendingApproval(requestId: string): Promise<PendingApprovalLoad> {
  let response: unknown
  try {
    response = await requestPendingApproval(requestId)
  } catch {
    return { status: 'transport-error' }
  }
  const parsed = parsePendingApprovalResponse(response, requestId)
  return parsed.status === 'error'
    ? { ...parsed, retryable: canRetryPendingApprovalLoad(parsed.error) }
    : parsed
}

export async function requirePendingApproval(requestId: string): Promise<DAppApprovalRequest> {
  const response = await requestPendingApproval(requestId)
  if (!isRecord(response) || response.error || !response.request) {
    throw new Error(getResponseErrorMessage(response) || 'Request not found or expired')
  }
  const parsed = parsePendingApprovalResponse(response, requestId)
  if (parsed.status === 'error') throw new Error(parsed.error)
  return parsed.request
}

export class InvalidApprovalReview extends Error {}

export async function updateApprovalReview(
  requestId: string,
  update: ApprovalReviewUpdate,
  messages: Readonly<{ failed: string; invalid: string }>
): Promise<Record<string, unknown>> {
  const { kind, ...fields } = update
  const response: unknown = await chrome.runtime.sendMessage({
    ...fields,
    type: approvalReviewMessageTypes[kind],
    requestId
  })
  if (!isRecord(response)) throw new Error(messages.failed)
  if (typeof response.error === 'string') throw new Error(response.error)
  if (!isRecord(response.data)) throw new InvalidApprovalReview(messages.invalid)
  return response.data
}

/** Ask the active approval window to adopt the Gas Station deadline before charging. */
export async function extendApprovalWindow(requestId: string): Promise<boolean> {
  const response: unknown = await chrome.runtime.sendMessage({
    type: 'DAPP_APPROVAL_EXTEND',
    requestId
  })
  return isRecord(response) && response.success === true
}

/** Rebuild an expired review; the window adopts the refreshed data for another confirmation. */
export async function refreshDAppApproval(
  requestId: string,
  messages: Readonly<{ failed: string; invalid: string }>
): Promise<Record<string, unknown>> {
  const response: unknown = await chrome.runtime.sendMessage({
    type: 'DAPP_APPROVAL_REFRESH',
    requestId
  })
  if (!isRecord(response)) throw new Error(messages.failed)
  if (typeof response.error === 'string') throw new Error(response.error)
  if (!isRecord(response.data)) throw new Error(messages.invalid)
  return response.data
}

export function readZcashApprovalFeePolicy(
  data: Readonly<{
    fundingSource?: unknown
    bonsaiFeeZats?: unknown
    amount?: string | number | null
  }>,
  { isSend, isShield }: Readonly<{ isSend: boolean; isShield: boolean }>
) {
  const fundingSource = isFundingSource(data.fundingSource) ? data.fundingSource : 'shielded'
  const isBonsai = (isSend || isShield) && fundingSource === 'bonsai'
  return {
    fundingSource,
    isBonsai,
    bonsaiFee: isBonsai ? readBonsaiApprovalFee(data.bonsaiFeeZats) : null,
    usesFeeTiers: (isSend || isShield) && !isBonsai,
    hasEnoughShieldingBalance:
      !isShield || isBonsai || hasEnoughTransparentBalanceToShield(data.amount)
  }
}

export async function estimateApprovalFee(
  requestId: string,
  feeTier: FeeTier,
  failureMessage: string
): Promise<QuotedFeeEstimate> {
  const response: unknown = await chrome.runtime.sendMessage({
    type: 'ESTIMATE_APPROVAL_FEE',
    requestId,
    feeTier
  })
  if (!isRecord(response) || response.error) {
    throw new Error(getResponseErrorMessage(response) || failureMessage)
  }
  const { fee, marginalFeeZats, feeQuote } = response
  if (
    typeof fee !== 'string' ||
    typeof marginalFeeZats !== 'string' ||
    !isRecord(feeQuote) ||
    typeof feeQuote.id !== 'string' ||
    typeof feeQuote.standardMarginalFeeZats !== 'number' ||
    typeof feeQuote.expiresAt !== 'number'
  ) {
    throw new Error(getResponseErrorMessage(response) || failureMessage)
  }
  return {
    feeZats: fee,
    marginalFeeZats,
    feeQuote: {
      id: feeQuote.id,
      standardMarginalFeeZats: feeQuote.standardMarginalFeeZats,
      expiresAt: feeQuote.expiresAt
    }
  }
}

export async function recheckTieredApprovalFee(
  requestId: string | null,
  {
    feeQuote,
    feeZats,
    feeTier
  }: Readonly<{ feeQuote: FeeQuote; feeZats: number; feeTier: FeeTier }>
) {
  const feeQuoteId = feeQuote.id
  const marginalFeeZats = marginalFeeForTier(feeTier, feeQuote.standardMarginalFeeZats)
  const response: unknown = await chrome.runtime.sendMessage({
    type: 'ESTIMATE_APPROVAL_FEE',
    requestId,
    marginalFeeZats,
    feeQuoteId
  })
  if (
    !isRecord(response) ||
    response.error ||
    response.marginalFeeZats !== String(marginalFeeZats) ||
    !isRecord(response.feeQuote) ||
    response.feeQuote.id !== feeQuoteId ||
    response.fee !== String(feeZats)
  ) {
    return null
  }
  return { marginalFeeZats, feeQuoteId, feeTier, feeZats }
}

export async function loadEvmApprovalRawFeeTierPreviews(
  requestId: string,
  messages: Readonly<{ unavailable: string; invalid: string }>
): Promise<Partial<Record<NetworkFeeTier, string>>> {
  const response: unknown = await chrome.runtime.sendMessage({
    type: 'DAPP_EVM_FEE_TIER_PREVIEWS',
    requestId
  })
  if (!isRecord(response)) throw new Error(messages.unavailable)
  if (typeof response.error === 'string') throw new Error(response.error)
  if (!isRecord(response.previews)) throw new Error(messages.invalid)
  const previews = response.previews
  return Object.fromEntries(
    (['low', 'standard', 'fast'] as const).flatMap(tier => {
      const raw = previews[tier]
      return typeof raw === 'string' && /^(0|[1-9]\d{0,77})$/.test(raw) ? [[tier, raw]] : []
    })
  )
}

export async function loadEvmApprovalFeeTierPreviews(
  requestId: string,
  currency: Readonly<{ symbol: string; decimals: number }>,
  selection: EvmFeeSelection,
  messages: Readonly<{ unavailable: string; invalid: string }>
) {
  const previews = await loadEvmApprovalRawFeeTierPreviews(requestId, messages)
  return estimateNetworkFeeTierPreviews(
    async tier => previews[tier] ?? null,
    currency,
    selection.kind === 'tier' ? selection.tier : undefined
  )
}

export async function requireBonsaiApprovalReview(
  requestId: string,
  action: DAppApprovalAction | 'unknown',
  reviewed: Readonly<Record<string, unknown>>,
  invalidMessage: string
) {
  const request = await requirePendingApproval(requestId)
  if (
    request.action !== action ||
    request.action === 'exportViewingKey' ||
    request.data.fundingSource !== 'bonsai' ||
    request.data.bonsaiFeeZats !== reviewed.bonsaiFeeZats ||
    request.data.sourceAddress !== reviewed.sourceAddress ||
    request.data.to !== reviewed.to ||
    request.data.amount !== reviewed.amount
  ) {
    throw new InvalidApprovalReview(invalidMessage)
  }
}

export function readBonsaiApprovalFee(value: unknown) {
  if (typeof value !== 'string' || !/^[1-9]\d{0,15}$/.test(value)) return null
  const feeZats = Number(value)
  if (!Number.isSafeInteger(feeZats)) return null
  return { feeZats, feeZec: formatBaseUnitDecimalAmount(value, ZEC_DECIMALS) }
}

export function readShieldDepositFeeDeadline(
  request: DAppApprovalRequest | undefined,
  data: Readonly<{ networkFeeExpiresAt?: unknown }>
): number | null {
  if (request?.action !== 'shieldReceive' || !('networkFeeExpiresAt' in request.data)) return null
  return Number(data.networkFeeExpiresAt) || 0
}

export function readShieldDepositFee(value: unknown) {
  if (
    !isRecord(value) ||
    typeof value.networkFee !== 'string' ||
    typeof value.networkFeeExpiresAt !== 'string'
  )
    throw new Error('Invalid Shield deposit fee')
  const feeZats = Number(parseDisplayUnitAmount(value.networkFee, ZEC_DECIMALS))
  const expiresAt = Number(value.networkFeeExpiresAt)
  if (
    !Number.isSafeInteger(feeZats) ||
    feeZats <= 0 ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= 0
  ) {
    throw new Error('Invalid Shield deposit fee')
  }
  return { networkFee: value.networkFee, expiresAt, feeZats }
}

export async function renewShieldDepositFee(
  requestId: string,
  expiresAt: number,
  signal: AbortSignal
) {
  await waitForDelayOrAbort(Math.max(0, expiresAt - Date.now()), signal)
  while (!signal.aborted) {
    try {
      const response = await withTimeout(
        chrome.runtime.sendMessage({ type: 'REFRESH_SHIELD_DEPOSIT_FEE', requestId }),
        10_000,
        'Shield deposit fee'
      )
      const fee = readShieldDepositFee(response)
      if (fee.expiresAt > Date.now()) return signal.aborted ? null : fee
    } catch {
      if (signal.aborted) return null
    }
    await waitForDelayOrAbort(2_000, signal)
  }
  return null
}

function isSupportedApprovalAction(value: unknown): value is DAppApprovalAction {
  return (
    typeof value === 'string' && (SUPPORTED_APPROVAL_ACTIONS as readonly string[]).includes(value)
  )
}

export function parsePendingApprovalResponse(
  value: unknown,
  expectedRequestId: string
): PendingApprovalResponse {
  if (!isRecord(value)) {
    return { status: 'error', error: 'Unable to load this approval request.' }
  }

  if (typeof value.error === 'string') {
    return {
      status: 'error',
      error: value.error.trim() || 'Unable to load this approval request.'
    }
  }

  const request = value.request
  if (
    !isRecord(request) ||
    request.id !== expectedRequestId ||
    typeof request.origin !== 'string' ||
    !presentDAppSite(request.origin) ||
    !isSupportedApprovalAction(request.action) ||
    !isRecord(request.data)
  ) {
    return { status: 'error', error: 'Invalid or unsupported approval request.' }
  }

  const { id, origin, action, walletId, accountId } = request
  if (action === 'exportViewingKey') {
    const { network } = request
    const { accountName, faviconPageUrl } = request.data
    if (
      typeof accountName !== 'string' ||
      !accountName.trim() ||
      (network !== 'mainnet' && network !== 'testnet') ||
      typeof walletId !== 'string' ||
      !walletId.trim() ||
      typeof accountId !== 'string' ||
      !accountId.trim()
    ) {
      return { status: 'error', error: 'Invalid Zcash viewing key approval request.' }
    }
    return {
      status: 'ready',
      request: {
        id,
        origin,
        action,
        walletId,
        accountId,
        network,
        data: {
          accountName,
          ...(typeof faviconPageUrl === 'string' ? { faviconPageUrl } : {})
        }
      }
    }
  }

  return {
    status: 'ready',
    request: {
      id,
      origin,
      action,
      data: request.data,
      ...(typeof walletId === 'string' ? { walletId } : {}),
      ...(typeof accountId === 'string' ? { accountId } : {})
    }
  }
}
