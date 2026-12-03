import { createAssetId } from '@/core/chains/registry/asset-id'
import type { ChainId } from '@/core/chains/domain/chain'
import type { NetworkFeeTier } from '@/core/transactions/domain'
import { quoteReviewPrimaryAction } from '@/popup/services/quote-review'

const RAW_AMOUNT = /^(0|[1-9][0-9]*)$/
const sponsoredTransferIds = new Set<string>()

export interface EvmGasPaymentTokenConfig {
  readonly address: string
  readonly symbol: string
  readonly decimals: number
  readonly priority: number
  readonly approveResetRequired?: boolean
}

export interface EvmGasPaymentPortfolioAsset {
  readonly id: string
  readonly chainId: string
  readonly namespace: string
  readonly reference: string
  readonly decimals: number
  readonly symbol: string
  readonly balanceRaw: string
}

export interface EvmGasPaymentCandidate {
  readonly assetId: string
  readonly address: string
  readonly symbol: string
  readonly decimals: number
  readonly priority: number
  readonly balanceRaw: string
  readonly approveResetRequired: boolean
}

export type EvmGasPaymentSelection =
  | { readonly kind: 'native' }
  | { readonly kind: 'token'; readonly assetId: string }

export interface EvmGasPaymentQuoteView {
  readonly feeRaw: string | null
  readonly unavailable?: boolean
}

export interface SelectEvmGasPaymentInput {
  readonly manual: EvmGasPaymentSelection | null
  readonly nativeBalanceRaw: string | null
  readonly nativeEstimateInsufficient: boolean
  readonly transferAssetId: string
  readonly transferAmountRaw: string | null
  readonly candidates: readonly EvmGasPaymentCandidate[]
  readonly quotes: Readonly<Record<string, EvmGasPaymentQuoteView | undefined>>
  readonly quotesReady: boolean
  readonly degraded: boolean
}

export interface SelectEvmGasPaymentResult {
  readonly selection: EvmGasPaymentSelection
  readonly manualInvalid: boolean
}

export type EvmGasPaymentDelegationState = 'none' | 'ours' | 'other' | 'contract'

export interface EvmGasPaymentDelegation {
  readonly state: EvmGasPaymentDelegationState
  readonly delegate?: string
}

export type EvmGasPaymentReviewPhase = 'ready' | 'expired' | 'prepare-failed' | 'fee-changed'

/**
 * Send already drops assets whose registry verification is `blocked`.
 * Sponsorship uses that same flag when the portfolio view still carries it.
 */
export function isEvmGasPaymentAssetBlocked(verification: string | null | undefined): boolean {
  return verification === 'blocked'
}

/** Public Send for a software main account when a gas API origin is configured. */
export function isEvmGasPaymentSurfaceEnabled(input: {
  readonly originConfigured: boolean
  readonly chainEnabled: boolean
  readonly accountKind: 'software' | 'hardware' | 'private-key' | null
  readonly sourceMode: 'main' | 'private'
  readonly sendPrivately: boolean
  readonly assetBlocked: boolean
}): boolean {
  return (
    input.originConfigured &&
    input.chainEnabled &&
    input.accountKind === 'software' &&
    input.sourceMode === 'main' &&
    !input.sendPrivately &&
    !input.assetBlocked
  )
}

export function evmGasPaymentSpeed(tier: NetworkFeeTier): 'slow' | 'standard' | 'fast' {
  if (tier === 'low') return 'slow'
  if (tier === 'fast') return 'fast'
  return 'standard'
}

export function shortenEvmDelegate(address: string): string {
  return /^0x[0-9a-fA-F]{40}$/.test(address)
    ? `${address.slice(0, 6)}\u2026${address.slice(-4)}`
    : address
}

export function evmGasPaymentDelegationLine(
  delegation: EvmGasPaymentDelegation | null
): { readonly tone: 'warning' | 'default'; readonly message: string } | null {
  if (!delegation || delegation.state === 'ours' || delegation.state === 'contract') return null
  if (delegation.state === 'none') return { tone: 'default', message: 'Smart account: Enable' }
  const delegate = delegation.delegate ? ` (${shortenEvmDelegate(delegation.delegate)})` : ''
  return { tone: 'warning', message: `Replaces current delegation${delegate}` }
}

export function evmGasQuoteUnavailableMessage(symbol: string): string {
  return symbol === 'USDC' ? 'USDC fee quote unavailable.' : `${symbol} fee quote unavailable.`
}

export function evmGasPaymentPrepareFailureMessage(symbol: string): string {
  return symbol === 'USDC'
    ? "Couldn't prepare the USDC fee payment."
    : `Couldn't prepare the ${symbol} fee payment.`
}

export function sponsoredTransferSpendableRaw(
  availableRaw: string,
  feeRaw: string | null,
  sameAsset: boolean
): string {
  if (!sameAsset || feeRaw === null || !RAW_AMOUNT.test(availableRaw) || !RAW_AMOUNT.test(feeRaw)) {
    return availableRaw
  }
  return BigInt(availableRaw) > BigInt(feeRaw)
    ? (BigInt(availableRaw) - BigInt(feeRaw)).toString()
    : '0'
}

export function rememberEvmSponsoredTransfer(transactionId: string): void {
  sponsoredTransferIds.add(transactionId)
}

export function isEvmUserOperationSubmission(intent: unknown): boolean {
  if (!intent || typeof intent !== 'object') return false
  const submission = (intent as { submission?: unknown }).submission
  if (!submission || typeof submission !== 'object') return false
  return (submission as { kind?: unknown }).kind === 'user-operation'
}

export function isEvmSponsoredTransfer(intent: unknown, transactionId?: string): boolean {
  return (
    isEvmUserOperationSubmission(intent) ||
    (transactionId !== undefined && sponsoredTransferIds.has(transactionId))
  )
}

export function resolveEvmGasPaymentCandidates(
  chainId: string,
  tokens: readonly EvmGasPaymentTokenConfig[],
  assets: readonly EvmGasPaymentPortfolioAsset[]
): readonly EvmGasPaymentCandidate[] {
  const candidates: EvmGasPaymentCandidate[] = []
  for (const token of tokens) {
    const assetId = erc20AssetId(chainId, token.address)
    if (!assetId || !Number.isInteger(token.decimals) || token.decimals < 0) continue
    const asset = assets.find(
      entry =>
        entry.chainId === chainId &&
        entry.namespace === 'erc20' &&
        (entry.id === assetId || entry.reference.toLowerCase() === token.address.toLowerCase())
    )
    if (!asset || asset.decimals !== token.decimals) continue
    candidates.push({
      assetId: asset.id,
      address: token.address.toLowerCase(),
      symbol: asset.symbol || token.symbol,
      decimals: asset.decimals,
      priority: token.priority,
      balanceRaw: RAW_AMOUNT.test(asset.balanceRaw) ? asset.balanceRaw : '0',
      approveResetRequired: token.approveResetRequired === true
    })
  }
  return candidates.sort(
    (left, right) => left.priority - right.priority || left.assetId.localeCompare(right.assetId)
  )
}

export function selectEvmGasPayment(input: SelectEvmGasPaymentInput): SelectEvmGasPaymentResult {
  if (input.manual?.kind === 'native') {
    return { selection: input.manual, manualInvalid: false }
  }
  if (input.manual?.kind === 'token') {
    return {
      selection: input.manual,
      manualInvalid: isManualTokenInvalid(input, input.manual.assetId)
    }
  }

  const nativeBalance =
    input.nativeBalanceRaw !== null && RAW_AMOUNT.test(input.nativeBalanceRaw)
      ? BigInt(input.nativeBalanceRaw)
      : null
  if (nativeBalance === null || (nativeBalance > 0n && !input.nativeEstimateInsufficient)) {
    return { selection: { kind: 'native' }, manualInvalid: false }
  }
  if (input.degraded || input.candidates.length === 0) {
    return { selection: { kind: 'native' }, manualInvalid: false }
  }
  if (!input.quotesReady) {
    const funded = [...input.candidates]
      .filter(candidate => positiveBalance(candidate.balanceRaw))
      .sort(byPriority)
    const sameAsset = funded.find(candidate => candidate.assetId === input.transferAssetId)
    const preselected = sameAsset ?? funded[0]
    return preselected
      ? { selection: { kind: 'token', assetId: preselected.assetId }, manualInvalid: false }
      : { selection: { kind: 'native' }, manualInvalid: false }
  }

  const sameAsset = input.candidates.find(candidate => candidate.assetId === input.transferAssetId)
  if (sameAsset && coversFee(input, sameAsset)) {
    return { selection: { kind: 'token', assetId: sameAsset.assetId }, manualInvalid: false }
  }
  const covered = [...input.candidates]
    .sort(byPriority)
    .find(candidate => coversFee(input, candidate))
  return covered
    ? { selection: { kind: 'token', assetId: covered.assetId }, manualInvalid: false }
    : { selection: { kind: 'native' }, manualInvalid: false }
}

export function evmGasPaymentReviewAction(input: {
  readonly phase: EvmGasPaymentReviewPhase
  readonly onConfirm: () => void
  readonly onRefresh: () => void
  readonly onAcceptFee: () => void
  readonly confirmDisabled?: boolean
}) {
  return quoteReviewPrimaryAction({
    confirmLabel: 'Confirm',
    onConfirm: input.onConfirm,
    confirmDisabled: input.confirmDisabled ?? false,
    refresh:
      input.phase === 'prepare-failed'
        ? { onClick: input.onRefresh, retry: true }
        : input.phase === 'expired'
          ? { onClick: input.onRefresh }
          : undefined,
    accept:
      input.phase === 'fee-changed'
        ? { label: 'Accept new fee', onClick: input.onAcceptFee }
        : undefined
  })
}

function isManualTokenInvalid(input: SelectEvmGasPaymentInput, assetId: string): boolean {
  const candidate = input.candidates.find(entry => entry.assetId === assetId)
  if (!candidate) return true
  if (!input.quotesReady) return false
  const quote = input.quotes[assetId]
  if (quote?.unavailable) return true
  if (!quote?.feeRaw) return false
  return !coversFee(input, candidate)
}

function coversFee(input: SelectEvmGasPaymentInput, candidate: EvmGasPaymentCandidate): boolean {
  const quote = input.quotes[candidate.assetId]
  if (!quote?.feeRaw || quote.unavailable || !RAW_AMOUNT.test(quote.feeRaw)) return false
  if (!RAW_AMOUNT.test(candidate.balanceRaw)) return false
  const fee = BigInt(quote.feeRaw)
  const required =
    candidate.assetId === input.transferAssetId
      ? input.transferAmountRaw !== null && RAW_AMOUNT.test(input.transferAmountRaw)
        ? fee + BigInt(input.transferAmountRaw)
        : null
      : fee
  return required !== null && BigInt(candidate.balanceRaw) >= required
}

function positiveBalance(balanceRaw: string): boolean {
  return RAW_AMOUNT.test(balanceRaw) && BigInt(balanceRaw) > 0n
}

function byPriority(left: EvmGasPaymentCandidate, right: EvmGasPaymentCandidate): number {
  return left.priority - right.priority || left.assetId.localeCompare(right.assetId)
}

function erc20AssetId(chainId: string, address: string): string | null {
  const reference = address.trim().toLowerCase()
  if (!/^eip155:[1-9][0-9]*$/.test(chainId)) return null
  if (!/^0x[0-9a-f]{40}$/.test(reference) || /^0x0{40}$/.test(reference)) return null
  try {
    return createAssetId(chainId as ChainId, 'erc20', reference)
  } catch {
    return null
  }
}
