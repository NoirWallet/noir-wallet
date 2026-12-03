import {
  EVM_GAS_PAYMENT_PROTOCOL,
  isEvmGasPaymentChainEnabled,
  listEvmGasPaymentTokens,
  type EvmGasPaymentToken
} from '@/config/evm-gas-payment'
import type { AssetRegistry } from '@/core/chains/registry'
import { parseAccountId } from '@/core/accounts/domain'
import { createAssetId, parseAssetId, parseChainId } from '@/core/chains/registry'
import { parseKeyDomainId } from '@/core/keyring/domain'
import {
  parseTransactionEventId,
  parseTransactionId,
  parseTransactionSegmentId,
  type TransactionGraph
} from '@/core/transactions/domain'
import type { TransactionRepository } from '@/ports/repositories'
import { LatestAttempt, waitForDelayOrAbort } from '@/lib/async-utils'
import type { DiagnosticLogDraft } from '@/lib/diagnostic-log'
import { type Hex } from 'viem'
import { hashAuthorization } from 'viem/utils'
import {
  maxTokenCostFromComponents,
  assertTokenDecimals,
  type UserOperationGasComponents
} from './cost'
import { assessSponsoredDelegation } from './delegation'
import { EvmGasPaymentError } from './errors'
import { checkErc20PaymasterData, type ParsedErc20PaymasterData } from './paymaster-data'
import { parseDelegationCode, type DelegationState } from './protocol'
import { type SponsoredPendingRecord, type SponsoredReviewStore } from './review-store'
import {
  EVM_GAS_CONFIRM_FRESHNESS_TIMEOUT_MS,
  EVM_GAS_CONFIRM_RENEW_THRESHOLD_MS,
  EVM_GAS_PREPARE_TIMEOUT_MS,
  EVM_GAS_QUOTE_TIMEOUT_MS,
  EVM_GAS_REVIEW_REFRESH_TIMEOUT_MS,
  EVM_GAS_REVIEW_TTL_MS,
  EVM_GAS_SEND_TIMEOUT_MS,
  EVM_GAS_UNCERTAIN_LOOKUP_MS,
  EVM_GAS_VALID_UNTIL_MARGIN_MS
} from './timeouts'
import {
  buildSponsoredCalls,
  buildSponsoredUserOperation,
  encodeErc20AllowanceCall,
  encodeErc20BalanceCall,
  encodeEntryPointNonceCall,
  encodeSponsoredCallData,
  estimationAuthorization,
  recoverSponsoredAuthorizationAddress,
  sponsoredUserOperationHash,
  sponsoredUserOperationTypedDataJson,
  type Eip7702Authorization
} from './user-operation'
import {
  StaleSponsoredResult,
  type SponsoredGasWorker,
  type SponsoredWorkerCall
} from './worker-api'
import { createEvmTransferGraph } from '../evm-transaction-graph'

const RAW_AMOUNT = /^(0|[1-9][0-9]*)$/
const ADDRESS = /^0x[0-9a-fA-F]{40}$/

export interface SponsoredAccount {
  readonly walletId: string
  readonly accountId: string
  readonly address: `0x${string}`
  readonly addressIndex: number
  readonly keyDomainKind: string
}

export interface SponsoredChainReader {
  assertChain(chainId: string, signal?: AbortSignal): Promise<void>
  getCode(chainId: string, address: string, signal?: AbortSignal): Promise<string>
  getNonce(
    chainId: string,
    address: string,
    block: 'latest' | 'pending',
    signal?: AbortSignal
  ): Promise<bigint>
  getNativeBalance(chainId: string, address: string, signal?: AbortSignal): Promise<bigint>
  call(chainId: string, to: string, data: string, signal?: AbortSignal): Promise<string>
}

export interface SponsoredAuthorizationSignature {
  readonly chainId: number
  readonly address: `0x${string}`
  readonly nonce: number
  readonly yParity: 0 | 1
  readonly r: `0x${string}`
  readonly s: `0x${string}`
  readonly hash: `0x${string}`
}

export interface SponsoredTransferInput {
  readonly chainId: string
  readonly assetId?: string
  readonly recipient?: string
  readonly amountRaw?: string
  readonly feeTokenAssetId?: string
  readonly feeTier?: 'low' | 'standard' | 'fast'
  readonly executionMode?: 'main' | 'private'
  readonly source?: 'extension' | 'dapp'
  readonly manualRetry?: boolean
  readonly phase?: 'prefetch' | 'quote'
  readonly signal?: AbortSignal
}

export interface SponsoredReviewView {
  readonly transactionId: string
  readonly pendingId: string
  readonly payloadFingerprint: string
  readonly expiresAt: number
  readonly quotedAt: number
  readonly feeRaw: string
  readonly feeTokenAssetId: string
  readonly delegation: { readonly state: DelegationState; readonly delegate?: string }
  readonly graph: TransactionGraph | null
  readonly maxFee: {
    readonly assetId: string
    readonly symbol: string
    readonly decimals: number
    readonly amountRaw: string
  }
  readonly delegationState: DelegationState
  readonly delegationLine: string | null
  readonly delegationTone: 'default' | 'warning' | null
  readonly authorizationRequired: boolean
}

export interface SponsoredTokenQuoteView {
  readonly assetId: string
  readonly feeRaw: string | null
  readonly tierFeeRaw: Partial<Record<'low' | 'standard' | 'fast', string>>
  readonly unavailable: { readonly message: string; readonly retriable: boolean } | null
}

export interface SponsoredQuoteView {
  readonly quotedAt: number
  readonly degraded: boolean
  readonly delegation: SponsoredReviewView['delegation']
  readonly delegationState: DelegationState
  readonly delegationLine: string | null
  readonly delegationTone: 'default' | 'warning' | null
  readonly authorizationRequired: boolean
  readonly chainId: string
  readonly feeTier: 'low' | 'standard' | 'fast'
  readonly tokens: readonly SponsoredTokenQuoteView[]
  readonly tokenMaxFee: SponsoredReviewView['maxFee'] | null
}

export interface SponsoredRefreshResult {
  readonly status: 'refreshed' | 'gas-fee-changed' | 'gas-quote-expired'
  readonly silent?: true
  readonly code?: 'gas-fee-changed' | 'gas-quote-expired'
  readonly message?: string
  readonly pendingId?: string
  readonly previousPendingId?: string
  readonly review?: SponsoredReviewView
}

export interface SponsoredSubmissionResult {
  readonly status: 'broadcast' | 'signed-pending-broadcast'
  readonly transactionId: string
  readonly userOperationHash: string
  readonly graph: TransactionGraph
}

interface ChainSnapshot {
  readonly delegation: ReturnType<typeof parseDelegationCode>
  readonly decision: ReturnType<typeof assessSponsoredDelegation>
  readonly latestNonce: bigint
  readonly pendingNonce: bigint
  readonly entryPointNonce: bigint
  readonly nativeBalance: bigint
  readonly feeBalance: bigint
  readonly allowance: bigint
}

interface ResolvedAsset {
  readonly assetId: string
  readonly kind: 'native' | 'erc20'
  readonly token?: `0x${string}`
  readonly symbol: string
  readonly decimals: number
}

interface PricedSponsorship {
  readonly feeRaw: bigint
  readonly cap: bigint
  readonly callData: Hex
  readonly gas: UserOperationGasComponents
  readonly maxFeePerGas: bigint
  readonly maxPriorityFeePerGas: bigint
  readonly tierFees: Partial<Record<'low' | 'standard' | 'fast', bigint>>
  readonly paymaster: `0x${string}`
  readonly paymasterData: Hex
  readonly parsed: ParsedErc20PaymasterData
  readonly allowance: bigint
  readonly snapshot: ChainSnapshot
}

type PaymasterDraft = Omit<PricedSponsorship, 'tierFees' | 'allowance' | 'snapshot' | 'parsed'> & {
  readonly ok: boolean
  readonly parsed?: ParsedErc20PaymasterData
}

interface AttemptSlot {
  key: string
  attempt: LatestAttempt
  id: number
}

export interface SponsoredTransferOrchestratorDependencies {
  readonly now: () => number
  readonly createId: () => string
  readonly networkMode: 'mainnet' | 'testnet'
  readonly available: () => boolean
  readonly loadAccount: (chainId: string) => Promise<SponsoredAccount | null>
  readonly chain: SponsoredChainReader
  readonly worker: SponsoredGasWorker
  readonly store: SponsoredReviewStore
  readonly repository: TransactionRepository
  readonly resolveAssets: () => Promise<AssetRegistry> | AssetRegistry
  readonly signTypedData: (input: {
    readonly walletId: string
    readonly chainId: string
    readonly address: `0x${string}`
    readonly addressIndex: number
    readonly typedDataJson: string
    readonly signal?: AbortSignal
  }) => Promise<Hex>
  readonly signAuthorization: (
    request: {
      readonly chainRef: string
      readonly delegateAddress: `0x${string}`
      readonly nonce: bigint
      readonly walletId: string
      readonly accountId: string
      readonly address: `0x${string}`
      readonly addressIndex: number
    },
    options?: { readonly signal?: AbortSignal }
  ) => Promise<SponsoredAuthorizationSignature>
  readonly recoverAuthorization?: (
    authorization: Eip7702Authorization
  ) => Promise<`0x${string}`> | `0x${string}`
  readonly diagnostics?: (draft: DiagnosticLogDraft) => void
}

function decimal(value: bigint): string {
  if (value < 0n) throw new Error('Invalid sponsored amount')
  return value.toString(10)
}

function decodeWord(value: string): bigint {
  if (!/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw new EvmGasPaymentError('gas-quote-unavailable', 'USDC fee quote unavailable.', {
      retryable: true
    })
  }
  return BigInt(value)
}

function numericChainId(chainId: string): number {
  const parsed = parseChainId(chainId)
  if (parsed.namespace !== 'eip155') {
    throw new EvmGasPaymentError('gas-payment-unavailable', 'Fee payment is unavailable.')
  }
  const numeric = Number(parsed.reference)
  if (!Number.isSafeInteger(numeric) || numeric <= 0) {
    throw new EvmGasPaymentError('gas-payment-unavailable', 'Fee payment is unavailable.')
  }
  return numeric
}

function delegationPresentation(state: DelegationState, delegate?: string) {
  if (state === 'none') {
    return { delegationLine: 'Smart account: Enable', delegationTone: 'default' as const }
  }
  if (state === 'other') {
    const short =
      delegate && ADDRESS.test(delegate)
        ? ` (${delegate.slice(0, 6)}\u2026${delegate.slice(-4)})`
        : ''
    return {
      delegationLine: `Replaces current delegation${short}`,
      delegationTone: 'warning' as const
    }
  }
  return { delegationLine: null, delegationTone: null }
}

function scaleFee(fee: bigint, from: bigint, to: bigint): bigint {
  if (from <= 0n) return fee
  return (fee * to + from - 1n) / from
}

async function fingerprintOf(record: {
  readonly chainId: string
  readonly networkMode: string
  readonly address: string
  readonly recipient: string
  readonly amountRaw: string
  readonly assetId: string
  readonly feeTokenAssetId: string
  readonly callData: string
  readonly reviewedFeeCapRaw: string
  readonly delegationState: string
  readonly delegate?: string
  readonly entryPointNonce: string
  readonly validUntil: string
}): Promise<string> {
  const canonical = JSON.stringify({
    chainId: record.chainId,
    networkMode: record.networkMode,
    sender: record.address.toLowerCase(),
    recipient: record.recipient.toLowerCase(),
    amountRaw: record.amountRaw,
    assetId: record.assetId,
    feeTokenAssetId: record.feeTokenAssetId,
    callData: record.callData.toLowerCase(),
    reviewedFeeCapRaw: record.reviewedFeeCapRaw,
    delegationState: record.delegationState,
    delegate: record.delegate?.toLowerCase() ?? '',
    entryPointNonce: record.entryPointNonce,
    validUntil: record.validUntil
  })
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical))
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

function gasOf(gas: UserOperationGasComponents): SponsoredPendingRecord['gas'] {
  return Object.freeze({
    preVerificationGas: decimal(gas.preVerificationGas),
    verificationGasLimit: decimal(gas.verificationGasLimit),
    callGasLimit: decimal(gas.callGasLimit),
    paymasterVerificationGasLimit: decimal(gas.paymasterVerificationGasLimit),
    paymasterPostOpGasLimit: decimal(gas.paymasterPostOpGasLimit)
  })
}

function gasFrom(record: SponsoredPendingRecord): UserOperationGasComponents {
  return Object.freeze({
    preVerificationGas: BigInt(record.gas.preVerificationGas),
    verificationGasLimit: BigInt(record.gas.verificationGasLimit),
    callGasLimit: BigInt(record.gas.callGasLimit),
    paymasterVerificationGasLimit: BigInt(record.gas.paymasterVerificationGasLimit),
    paymasterPostOpGasLimit: BigInt(record.gas.paymasterPostOpGasLimit)
  })
}

export class SponsoredTransferOrchestrator {
  private readonly tails = new Map<string, Promise<unknown>>()
  private readonly attempts = new Map<string, AttemptSlot>()
  private sequence = 1

  constructor(private readonly dependencies: SponsoredTransferOrchestratorDependencies) {}

  async estimate(input: SponsoredTransferInput): Promise<SponsoredQuoteView> {
    try {
      return await this.estimateWithin(input)
    } catch (error) {
      this.fail(error)
    }
  }

  async prepare(input: SponsoredTransferInput): Promise<SponsoredReviewView> {
    try {
      const account = await this.requireAccount(input)
      return await this.lock(this.accountKey(account), () => this.prepareWithin(input, account))
    } catch (error) {
      this.fail(error)
    }
  }

  async refresh(input: {
    readonly id: string
    readonly payloadFingerprint?: string
    readonly signal?: AbortSignal
  }): Promise<SponsoredRefreshResult> {
    try {
      const current = await this.dependencies.store.get(input.id)
      if (!current) {
        return {
          status: 'gas-quote-expired',
          code: 'gas-quote-expired',
          message: 'Quote expired.'
        }
      }
      const account = await this.requireStoredAccount(current, input.signal)
      return await this.lock(this.accountKey(account), () =>
        this.refreshWithin(current, account, input)
      )
    } catch (error) {
      this.fail(error)
    }
  }

  async approve(input: {
    readonly id: string
    readonly payloadFingerprint: string
    readonly signal?: AbortSignal
  }): Promise<SponsoredSubmissionResult> {
    try {
      const current = await this.dependencies.store.get(input.id)
      if (!current || current.phase === 'rejected') {
        throw new EvmGasPaymentError('review-changed', 'The transfer changed.')
      }
      const account = await this.requireStoredAccount(current, input.signal)
      return await this.lock(this.accountKey(account), () =>
        this.approveWithin(current, account, input)
      )
    } catch (error) {
      this.fail(error)
    }
  }

  async resume(input: {
    readonly id: string
    readonly signal?: AbortSignal
  }): Promise<SponsoredSubmissionResult> {
    try {
      const current = await this.dependencies.store.get(input.id)
      if (!current || !current.signedUserOperation || !current.userOperationHash) {
        throw new EvmGasPaymentError('review-changed', 'The transfer changed.')
      }
      const account = await this.requireStoredAccount(current, input.signal)
      return await this.lock(this.accountKey(account), () =>
        this.resumeWithin(current, account, input.signal)
      )
    } catch (error) {
      this.fail(error)
    }
  }

  private async estimateWithin(input: SponsoredTransferInput): Promise<SponsoredQuoteView> {
    this.assertRequest(input)
    const account = await this.requireAccount(input)
    const tier = input.feeTier ?? 'standard'
    const quotedAt = this.now()
    const snapshot = await this.readDelegation(account, input.chainId, input.signal)
    const presentation = delegationPresentation(
      snapshot.delegation.state,
      snapshot.delegation.delegate
    )
    const base = {
      quotedAt,
      degraded: false,
      delegation: {
        state: snapshot.delegation.state,
        ...(snapshot.delegation.delegate ? { delegate: snapshot.delegation.delegate } : {})
      },
      delegationState: snapshot.delegation.state,
      ...presentation,
      authorizationRequired: snapshot.decision.available && snapshot.decision.authorizationRequired,
      chainId: input.chainId,
      feeTier: tier,
      tokenMaxFee: null
    }
    if (!snapshot.decision.available) {
      const message =
        snapshot.decision.reason === 'pending-eoa'
          ? 'Wait for the pending transaction to finish.'
          : 'Fee payment is unavailable.'
      const tokens = this.configuredTokens(input.chainId).map(token =>
        this.unavailableToken(input.chainId, token, message, false)
      )
      return { ...base, tokens }
    }
    if (input.phase === 'prefetch' || !input.assetId || !input.recipient || !input.amountRaw) {
      return { ...base, tokens: [] }
    }
    const transfer = await this.resolveTransfer(input)
    const tokens: SponsoredTokenQuoteView[] = []
    let degraded = false
    let selected: SponsoredReviewView['maxFee'] | null = null
    for (const token of this.configuredTokens(input.chainId)) {
      if (this.now() >= quotedAt + EVM_GAS_QUOTE_TIMEOUT_MS) {
        tokens.push(this.unavailableToken(input.chainId, token, 'Request timed out.', true))
        continue
      }
      try {
        const priced = await this.priceToken({
          account,
          chainId: input.chainId,
          transfer,
          token,
          tier,
          deadlineAt: quotedAt + EVM_GAS_QUOTE_TIMEOUT_MS,
          bypassCircuit: input.manualRetry === true,
          latestKey: this.quoteKey(input),
          signal: input.signal
        })
        const assetId = this.feeAssetId(input.chainId, token)
        tokens.push({
          assetId,
          feeRaw: decimal(priced.feeRaw),
          tierFeeRaw: Object.fromEntries(
            Object.entries(priced.tierFees).map(([name, fee]) => [name, decimal(fee as bigint)])
          ),
          unavailable: null
        })
        if (!selected || input.feeTokenAssetId === assetId) {
          selected = {
            assetId,
            symbol: token.symbol,
            decimals: token.decimals,
            amountRaw: decimal(priced.feeRaw)
          }
        }
      } catch (error) {
        if (error instanceof StaleSponsoredResult) throw error
        if (error instanceof EvmGasPaymentError && error.code === 'gas-payment-degraded') {
          degraded = true
          tokens.push(this.unavailableToken(input.chainId, token, error.message, false))
          continue
        }
        const known = error instanceof EvmGasPaymentError ? error : null
        tokens.push(
          this.unavailableToken(
            input.chainId,
            token,
            known?.message ?? 'USDC fee quote unavailable.',
            known?.retryable ?? true
          )
        )
      }
    }
    return { ...base, degraded, tokens, tokenMaxFee: selected }
  }

  private async prepareWithin(
    input: SponsoredTransferInput,
    account: SponsoredAccount
  ): Promise<SponsoredReviewView> {
    this.assertRequest(input)
    if (!input.assetId || !input.recipient || !input.amountRaw || !input.feeTokenAssetId) {
      throw new EvmGasPaymentError('gas-payment-unavailable', 'Fee payment is unavailable.')
    }
    const attempt = this.beginAttempt(this.accountKey(account), this.quoteKey(input), true)
    const transfer = await this.resolveTransfer(input)
    const token = this.tokenByAssetId(input.chainId, input.feeTokenAssetId)
    if (!token)
      throw new EvmGasPaymentError('gas-payment-unavailable', 'Fee payment is unavailable.')
    const feeAsset = await this.findAsset(input.chainId, this.feeAssetId(input.chainId, token))
    if (!feeAsset)
      throw new EvmGasPaymentError('gas-payment-unavailable', 'Fee payment is unavailable.')
    assertTokenDecimals(token.decimals, feeAsset.decimals)
    const priced = await this.priceToken({
      account,
      chainId: input.chainId,
      transfer,
      token,
      tier: input.feeTier ?? 'standard',
      deadlineAt: this.now() + EVM_GAS_PREPARE_TIMEOUT_MS,
      bypassCircuit: input.manualRetry === true,
      latestKey: this.quoteKey(input),
      signal: input.signal
    })
    const record = await this.recordFromPrice(account, input, transfer, token, priced)
    if (!attempt()) {
      await this.dependencies.store.reject(record.id)
      throw new EvmGasPaymentError('review-changed', 'The transfer changed.')
    }
    await this.dependencies.store.put(record)
    return this.reviewView(record, null)
  }

  private async refreshWithin(
    current: SponsoredPendingRecord,
    account: SponsoredAccount,
    input: { readonly payloadFingerprint?: string; readonly signal?: AbortSignal }
  ): Promise<SponsoredRefreshResult> {
    if (current.phase !== 'review') {
      throw new EvmGasPaymentError('review-changed', 'The transfer changed.')
    }
    if (input.payloadFingerprint && input.payloadFingerprint !== current.payloadFingerprint) {
      throw new EvmGasPaymentError('review-changed', 'The transfer changed.')
    }
    if (this.now() >= current.expiresAt) {
      return { status: 'gas-quote-expired', code: 'gas-quote-expired', message: 'Quote expired.' }
    }
    let priced: PricedSponsorship
    try {
      priced = await this.reprice(current, account, {
        chainId: current.chainId,
        numericChainId: numericChainId(current.chainId),
        deadlineAt: this.now() + EVM_GAS_REVIEW_REFRESH_TIMEOUT_MS,
        signal: input.signal,
        latestKey: `refresh:${current.id}`
      })
    } catch (error) {
      if (this.now() >= current.expiresAt) {
        return { status: 'gas-quote-expired', code: 'gas-quote-expired', message: 'Quote expired.' }
      }
      throw error
    }
    if (priced.snapshot.delegation.state !== current.delegationState) {
      await this.dependencies.store.reject(current.id)
      throw new EvmGasPaymentError('review-changed', 'The transfer changed.')
    }
    const replacement = await this.replaceReview(current, account, priced)
    if (priced.feeRaw > BigInt(current.reviewedFeeCapRaw)) {
      return {
        status: 'gas-fee-changed',
        code: 'gas-fee-changed',
        message: 'The fee changed.',
        review: this.reviewView(replacement, null)
      }
    }
    return {
      status: 'refreshed',
      silent: true,
      pendingId: replacement.id,
      previousPendingId: current.id,
      review: this.reviewView(replacement, null)
    }
  }

  private async approveWithin(
    current: SponsoredPendingRecord,
    account: SponsoredAccount,
    input: { readonly payloadFingerprint: string; readonly signal?: AbortSignal }
  ): Promise<SponsoredSubmissionResult> {
    if (current.phase === 'signed' || current.phase === 'submitted') {
      return this.existingSubmission(current)
    }
    if (current.phase !== 'review' || input.payloadFingerprint !== current.payloadFingerprint) {
      throw new EvmGasPaymentError('review-changed', 'The transfer changed.')
    }
    if (this.now() >= current.expiresAt) {
      throw new EvmGasPaymentError('gas-quote-expired', 'Quote expired.')
    }
    let record = current
    const validFor = Number(BigInt(record.validUntil) * 1000n - BigInt(this.now()))
    if (validFor < EVM_GAS_CONFIRM_RENEW_THRESHOLD_MS) {
      const priced = await this.reprice(record, account, {
        chainId: record.chainId,
        numericChainId: numericChainId(record.chainId),
        deadlineAt: this.now() + EVM_GAS_CONFIRM_FRESHNESS_TIMEOUT_MS,
        signal: input.signal,
        latestKey: `confirm:${record.id}`
      })
      if (priced.snapshot.delegation.state !== record.delegationState) {
        await this.dependencies.store.reject(record.id)
        throw new EvmGasPaymentError('review-changed', 'The transfer changed.')
      }
      const replacement = await this.replaceReview(record, account, priced)
      if (priced.feeRaw > BigInt(record.reviewedFeeCapRaw)) {
        throw new EvmGasPaymentError('gas-fee-changed', 'The fee changed.', {
          review: this.reviewView(replacement, null)
        })
      }
      record = replacement
    }
    await this.assertSignable(record, account, input.signal)
    return this.signAndSend(record, account, input.signal)
  }

  private async resumeWithin(
    current: SponsoredPendingRecord,
    account: SponsoredAccount,
    signal?: AbortSignal
  ): Promise<SponsoredSubmissionResult> {
    const graph = await this.readGraph(current)
    if (graph.root.status === 'failed' || graph.root.status === 'final') {
      throw new EvmGasPaymentError('gas-payment-unavailable', 'Fee payment is unavailable.')
    }
    if (
      graph.root.status === 'broadcast' ||
      graph.root.status === 'confirming' ||
      current.submissionStatus === 'broadcast'
    ) {
      return this.existingSubmission(current)
    }
    if (BigInt(current.validUntil) * 1000n <= BigInt(this.now())) {
      await this.failGraph(graph, current.segmentId, 'expired')
      await this.dependencies.store.put({
        ...current,
        phase: 'submitted',
        submissionStatus: 'signed-pending-broadcast'
      })
      throw new EvmGasPaymentError(
        'gas-quote-expired',
        'Fee quote expired before the transfer was sent. Start a new send.'
      )
    }
    return this.sendStored(current, account, signal)
  }

  private async priceToken(input: {
    readonly account: SponsoredAccount
    readonly chainId: string
    readonly transfer: ResolvedAsset & {
      readonly recipient: `0x${string}`
      readonly amount: bigint
    }
    readonly token: EvmGasPaymentToken
    readonly tier: 'low' | 'standard' | 'fast'
    readonly deadlineAt: number
    readonly bypassCircuit?: boolean
    readonly latestKey?: string
    readonly signal?: AbortSignal
    readonly callData?: Hex
    readonly cap?: bigint
  }): Promise<PricedSponsorship> {
    const snapshot = await this.readTokenState(
      input.account,
      input.chainId,
      input.token,
      input.signal
    )
    if (!snapshot.decision.available) {
      throw new EvmGasPaymentError(
        snapshot.decision.reason === 'pending-eoa'
          ? 'gas-payment-pending'
          : 'gas-payment-unavailable',
        snapshot.decision.reason === 'pending-eoa'
          ? 'Wait for the pending transaction to finish.'
          : 'Fee payment is unavailable.'
      )
    }
    if (snapshot.feeBalance === 0n) {
      throw new EvmGasPaymentError(
        'insufficient-token-balance',
        'Not enough of the fee token for the network fee.'
      )
    }
    const call = this.workerCall(input.chainId, input.deadlineAt, input)
    const prices = await this.dependencies.worker.getGasPrice(input.tier, call)
    const rate = await this.dependencies.worker.getTokenRate(input.token.address, call)
    const numeric = numericChainId(input.chainId)
    const authorization = snapshot.decision.authorizationRequired
      ? estimationAuthorization({
          chainId: numeric,
          delegate: EVM_GAS_PAYMENT_PROTOCOL.delegate,
          nonce: snapshot.latestNonce
        })
      : null
    const initialCallData =
      input.callData ??
      encodeSponsoredCallData(
        buildSponsoredCalls({
          paymaster: EVM_GAS_PAYMENT_PROTOCOL.paymaster,
          feeToken: input.token.address,
          allowance: snapshot.allowance,
          feeAmount: 1n,
          approveResetRequired: input.token.approveResetRequired,
          forEstimation: input.callData === undefined,
          transfer: {
            kind: input.transfer.kind,
            recipient: input.transfer.recipient,
            amount: input.transfer.amount,
            ...(input.transfer.token ? { token: input.transfer.token } : {})
          }
        })
      )
    const estimated = await this.estimateGas(
      input.account,
      input.token.address,
      snapshot,
      initialCallData,
      authorization,
      prices.selected,
      call
    )
    const preliminary = maxTokenCostFromComponents(estimated.gas, {
      postOpGas: rate.postOpGas,
      maxFeePerGas: prices.selected.maxFeePerGas,
      exchangeRate: rate.exchangeRate
    })
    const draft = await this.paymasterFor(
      input,
      snapshot,
      input.callData ??
        this.callDataFor(input, snapshot.allowance, input.cap ?? preliminary, false),
      estimated.gas,
      prices.selected,
      authorization,
      input.cap ?? preliminary,
      call
    )
    const checked = await this.ensurePaymaster(
      input,
      snapshot,
      draft,
      authorization,
      prices.selected,
      call
    )
    this.assertBalances(input.transfer, input.token, snapshot, checked.feeRaw)
    const tierFees: PricedSponsorship['tierFees'] = { [input.tier]: checked.feeRaw }
    for (const name of ['low', 'standard', 'fast'] as const) {
      if (name === input.tier) continue
      tierFees[name] = scaleFee(
        checked.feeRaw,
        prices.selected.maxFeePerGas,
        prices.tiers[name].maxFeePerGas
      )
    }
    return { ...checked, tierFees, allowance: snapshot.allowance, snapshot }
  }

  private async estimateGas(
    account: SponsoredAccount,
    token: `0x${string}`,
    snapshot: ChainSnapshot,
    callData: Hex,
    authorization: Eip7702Authorization | null,
    price: { readonly maxFeePerGas: bigint; readonly maxPriorityFeePerGas: bigint },
    call: SponsoredWorkerCall
  ) {
    const placeholder = buildSponsoredUserOperation({
      sender: account.address,
      nonce: snapshot.entryPointNonce,
      callData,
      gas: {
        preVerificationGas: 1n,
        verificationGasLimit: 1n,
        callGasLimit: 1n,
        paymasterVerificationGasLimit: 1n,
        paymasterPostOpGasLimit: 1n
      },
      maxFeePerGas: price.maxFeePerGas,
      maxPriorityFeePerGas: price.maxPriorityFeePerGas,
      paymaster: EVM_GAS_PAYMENT_PROTOCOL.paymaster,
      paymasterData: '0x',
      authorization,
      approveAmount: null
    })
    const stub = await this.dependencies.worker.getStubPaymaster(placeholder.wire, token, call)
    const stubbed = buildSponsoredUserOperation({
      ...placeholder,
      sender: account.address,
      nonce: snapshot.entryPointNonce,
      callData,
      gas: {
        preVerificationGas: 1n,
        verificationGasLimit: 1n,
        callGasLimit: 1n,
        paymasterVerificationGasLimit: stub.paymasterVerificationGasLimit,
        paymasterPostOpGasLimit: stub.paymasterPostOpGasLimit
      },
      maxFeePerGas: price.maxFeePerGas,
      maxPriorityFeePerGas: price.maxPriorityFeePerGas,
      paymaster: stub.paymaster,
      paymasterData: stub.paymasterData,
      authorization,
      approveAmount: null
    })
    const gas = await this.dependencies.worker.estimateGas(stubbed.wire, call)
    return { gas, stub }
  }

  private async paymasterFor(
    input: {
      readonly account: SponsoredAccount
      readonly chainId: string
      readonly token: EvmGasPaymentToken
    },
    snapshot: ChainSnapshot,
    callData: Hex,
    gas: UserOperationGasComponents,
    price: { readonly maxFeePerGas: bigint; readonly maxPriorityFeePerGas: bigint },
    authorization: Eip7702Authorization | null,
    cap: bigint,
    call: SponsoredWorkerCall
  ): Promise<PaymasterDraft> {
    const built = buildSponsoredUserOperation({
      sender: input.account.address,
      nonce: snapshot.entryPointNonce,
      callData,
      gas,
      maxFeePerGas: price.maxFeePerGas,
      maxPriorityFeePerGas: price.maxPriorityFeePerGas,
      paymaster: EVM_GAS_PAYMENT_PROTOCOL.paymaster,
      paymasterData: '0x',
      authorization,
      approveAmount: cap
    })
    const paymaster = await this.dependencies.worker.getPaymasterData(
      built.wire,
      input.token.address,
      call
    )
    const check = checkErc20PaymasterData({
      paymaster: paymaster.paymaster,
      paymasterData: paymaster.paymasterData,
      expectedPaymaster: EVM_GAS_PAYMENT_PROTOCOL.paymaster,
      expectedToken: input.token.address,
      gas,
      maxFeePerGas: price.maxFeePerGas,
      approveAmount: cap
    })
    return {
      ok: check.ok && check.parsed !== undefined,
      feeRaw: check.maxCostToken,
      cap,
      callData,
      gas,
      maxFeePerGas: price.maxFeePerGas,
      maxPriorityFeePerGas: price.maxPriorityFeePerGas,
      paymaster: EVM_GAS_PAYMENT_PROTOCOL.paymaster,
      paymasterData: paymaster.paymasterData,
      ...(check.parsed ? { parsed: check.parsed } : {})
    }
  }

  private async ensurePaymaster(
    input: {
      readonly account: SponsoredAccount
      readonly chainId: string
      readonly transfer: ResolvedAsset & {
        readonly recipient: `0x${string}`
        readonly amount: bigint
      }
      readonly token: EvmGasPaymentToken
      readonly callData?: Hex
      readonly cap?: bigint
    },
    snapshot: ChainSnapshot,
    draft: PaymasterDraft,
    authorization: Eip7702Authorization | null,
    price: { readonly maxFeePerGas: bigint; readonly maxPriorityFeePerGas: bigint },
    call: SponsoredWorkerCall
  ): Promise<Omit<PricedSponsorship, 'tierFees' | 'allowance' | 'snapshot'>> {
    const exactFee = draft.feeRaw > 0n ? draft.feeRaw : draft.cap
    const exactData = input.callData ?? this.callDataFor(input, snapshot.allowance, exactFee, false)
    const exactCap = input.cap ?? exactFee
    let current = draft
    if (
      exactData.toLowerCase() !== draft.callData.toLowerCase() ||
      exactCap !== draft.cap ||
      !draft.ok
    ) {
      current = await this.paymasterFor(
        input,
        snapshot,
        exactData,
        draft.gas,
        price,
        authorization,
        exactCap,
        call
      )
    }
    if (current.ok && current.parsed && current.feeRaw <= current.cap)
      return { ...current, parsed: current.parsed }
    const rebuiltFee = current.feeRaw > 0n ? current.feeRaw : exactFee
    const rebuilt = await this.paymasterFor(
      input,
      snapshot,
      input.callData ?? this.callDataFor(input, snapshot.allowance, rebuiltFee, false),
      current.gas,
      price,
      authorization,
      input.cap ?? rebuiltFee,
      call
    )
    if (!rebuilt.ok || !rebuilt.parsed || rebuilt.feeRaw > rebuilt.cap) {
      throw new EvmGasPaymentError('gas-fee-changed', 'The fee changed.')
    }
    return { ...rebuilt, parsed: rebuilt.parsed }
  }

  private callDataFor(
    input: {
      readonly token: EvmGasPaymentToken
      readonly transfer: ResolvedAsset & {
        readonly recipient: `0x${string}`
        readonly amount: bigint
      }
    },
    allowance: bigint,
    feeAmount: bigint,
    forEstimation: boolean
  ): Hex {
    return encodeSponsoredCallData(
      buildSponsoredCalls({
        paymaster: EVM_GAS_PAYMENT_PROTOCOL.paymaster,
        feeToken: input.token.address,
        allowance,
        feeAmount,
        approveResetRequired: input.token.approveResetRequired,
        forEstimation,
        transfer: {
          kind: input.transfer.kind,
          recipient: input.transfer.recipient,
          amount: input.transfer.amount,
          ...(input.transfer.token ? { token: input.transfer.token } : {})
        }
      })
    )
  }

  private async reprice(
    record: SponsoredPendingRecord,
    account: SponsoredAccount,
    call: SponsoredWorkerCall
  ): Promise<PricedSponsorship> {
    const token = this.tokenByAssetId(record.chainId, record.feeTokenAssetId)
    if (!token)
      throw new EvmGasPaymentError('gas-payment-unavailable', 'Fee payment is unavailable.')
    const transfer = {
      ...(await this.resolveStoredTransfer(record)),
      recipient: record.recipient,
      amount: BigInt(record.amountRaw)
    }
    const snapshot = await this.readTokenState(account, record.chainId, token, call.signal)
    if (!snapshot.decision.available) {
      throw new EvmGasPaymentError(
        snapshot.decision.reason === 'pending-eoa'
          ? 'gas-payment-pending'
          : 'gas-payment-unavailable',
        snapshot.decision.reason === 'pending-eoa'
          ? 'Wait for the pending transaction to finish.'
          : 'Fee payment is unavailable.'
      )
    }
    const prices = await this.dependencies.worker.getGasPrice('standard', call)
    const authorization = snapshot.decision.authorizationRequired
      ? estimationAuthorization({
          chainId: numericChainId(record.chainId),
          delegate: EVM_GAS_PAYMENT_PROTOCOL.delegate,
          nonce: snapshot.latestNonce
        })
      : null
    const same = await this.paymasterFor(
      { account, chainId: record.chainId, token },
      snapshot,
      record.callData,
      gasFrom(record),
      prices.selected,
      authorization,
      BigInt(record.reviewedFeeCapRaw),
      call
    )
    if (same.ok && same.parsed && same.feeRaw <= BigInt(record.reviewedFeeCapRaw)) {
      return {
        ...same,
        parsed: same.parsed,
        cap: BigInt(record.reviewedFeeCapRaw),
        tierFees: { standard: same.feeRaw },
        allowance: snapshot.allowance,
        snapshot
      }
    }
    const rebuilt = await this.priceToken({
      account,
      chainId: record.chainId,
      transfer,
      token,
      tier: 'standard',
      deadlineAt: call.deadlineAt,
      latestKey: call.latestKey,
      signal: call.signal
    })
    return rebuilt
  }

  private async replaceReview(
    current: SponsoredPendingRecord,
    account: SponsoredAccount,
    priced: PricedSponsorship
  ): Promise<SponsoredPendingRecord> {
    const token = this.tokenByAssetId(current.chainId, current.feeTokenAssetId)
    if (!token)
      throw new EvmGasPaymentError('gas-payment-unavailable', 'Fee payment is unavailable.')
    const transfer = await this.resolveStoredTransfer(current)
    const record = await this.recordFromPrice(
      account,
      {
        chainId: current.chainId,
        assetId: current.assetId,
        recipient: current.recipient,
        amountRaw: current.amountRaw,
        feeTokenAssetId: current.feeTokenAssetId,
        feeTier: 'standard'
      },
      { ...transfer, recipient: current.recipient, amount: BigInt(current.amountRaw) },
      token,
      priced
    )
    await this.dependencies.store.put(record)
    await this.dependencies.store.reject(current.id, record.id)
    return record
  }

  private async recordFromPrice(
    account: SponsoredAccount,
    input: SponsoredTransferInput,
    transfer: ResolvedAsset & { readonly recipient: `0x${string}`; readonly amount: bigint },
    token: EvmGasPaymentToken,
    priced: PricedSponsorship
  ): Promise<SponsoredPendingRecord> {
    const now = this.now()
    const validUntilMs = Number(priced.parsed.validUntil * 1000n)
    if (!Number.isSafeInteger(validUntilMs)) {
      throw new EvmGasPaymentError('gas-quote-expired', 'Quote expired.')
    }
    const expiresAt = Math.min(
      now + EVM_GAS_REVIEW_TTL_MS,
      validUntilMs - EVM_GAS_VALID_UNTIL_MARGIN_MS
    )
    if (expiresAt <= now) throw new EvmGasPaymentError('gas-quote-expired', 'Quote expired.')
    const cap = priced.cap
    const draft = {
      chainId: input.chainId,
      networkMode: this.dependencies.networkMode,
      address: account.address,
      recipient: transfer.recipient,
      amountRaw: decimal(transfer.amount),
      assetId: transfer.assetId,
      feeTokenAssetId: this.feeAssetId(input.chainId, token),
      callData: priced.callData,
      reviewedFeeCapRaw: decimal(cap),
      delegationState: priced.snapshot.delegation.state,
      ...(priced.snapshot.delegation.delegate
        ? { delegate: priced.snapshot.delegation.delegate }
        : {}),
      entryPointNonce: decimal(priced.snapshot.entryPointNonce),
      validUntil: decimal(priced.parsed.validUntil)
    }
    const id = this.dependencies.createId()
    return {
      schemaVersion: 1,
      id,
      phase: 'review',
      walletId: account.walletId,
      accountId: account.accountId,
      address: account.address,
      addressIndex: account.addressIndex,
      chainId: input.chainId,
      networkMode: this.dependencies.networkMode,
      assetId: transfer.assetId,
      recipient: transfer.recipient,
      amountRaw: decimal(transfer.amount),
      transferKind: transfer.kind,
      ...(transfer.token ? { transferToken: transfer.token } : {}),
      feeTokenAssetId: draft.feeTokenAssetId,
      feeTokenAddress: token.address,
      feeTokenSymbol: token.symbol,
      feeTokenDecimals: token.decimals,
      approveResetRequired: token.approveResetRequired,
      allowanceRaw: decimal(priced.allowance),
      feeRaw: decimal(priced.feeRaw),
      reviewedFeeCapRaw: decimal(cap),
      callData: priced.callData,
      entryPointNonce: decimal(priced.snapshot.entryPointNonce),
      eoaNonce: decimal(priced.snapshot.latestNonce),
      delegationState: priced.snapshot.delegation.state,
      ...(priced.snapshot.delegation.delegate
        ? { delegate: priced.snapshot.delegation.delegate }
        : {}),
      authorizationRequired:
        priced.snapshot.decision.available && priced.snapshot.decision.authorizationRequired,
      gas: gasOf(priced.gas),
      maxFeePerGas: decimal(priced.maxFeePerGas),
      maxPriorityFeePerGas: decimal(priced.maxPriorityFeePerGas),
      paymaster: priced.paymaster,
      paymasterData: priced.paymasterData,
      validUntil: decimal(priced.parsed.validUntil),
      validAfter: decimal(priced.parsed.validAfter),
      exchangeRate: decimal(priced.parsed.exchangeRate),
      postOpGas: decimal(priced.parsed.postOpGas),
      payloadFingerprint: await fingerprintOf(draft),
      expiresAt,
      quotedAt: now,
      createdAt: now
    }
  }

  private async assertSignable(
    record: SponsoredPendingRecord,
    account: SponsoredAccount,
    signal?: AbortSignal
  ): Promise<void> {
    if (this.now() >= record.expiresAt)
      throw new EvmGasPaymentError('gas-quote-expired', 'Quote expired.')
    const token = this.tokenByAssetId(record.chainId, record.feeTokenAssetId)
    if (!token)
      throw new EvmGasPaymentError('gas-payment-unavailable', 'Fee payment is unavailable.')
    const snapshot = await this.readTokenState(account, record.chainId, token, signal)
    if (snapshot.delegation.state !== record.delegationState) {
      await this.dependencies.store.reject(record.id)
      throw new EvmGasPaymentError('review-changed', 'The transfer changed.')
    }
    if (
      snapshot.decision.available &&
      snapshot.decision.authorizationRequired &&
      snapshot.latestNonce !== snapshot.pendingNonce
    ) {
      throw new EvmGasPaymentError(
        'gas-payment-pending',
        'Wait for the pending transaction to finish.'
      )
    }
    if (!snapshot.decision.available) {
      throw new EvmGasPaymentError(
        snapshot.decision.reason === 'pending-eoa'
          ? 'gas-payment-pending'
          : 'gas-payment-unavailable',
        snapshot.decision.reason === 'pending-eoa'
          ? 'Wait for the pending transaction to finish.'
          : 'Fee payment is unavailable.'
      )
    }
    if (snapshot.entryPointNonce !== BigInt(record.entryPointNonce)) {
      await this.dependencies.store.reject(record.id)
      throw new EvmGasPaymentError('review-changed', 'The transfer changed.')
    }
  }

  private async signAndSend(
    record: SponsoredPendingRecord,
    account: SponsoredAccount,
    signal?: AbortSignal
  ): Promise<SponsoredSubmissionResult> {
    const authorization = await this.authorize(record, account, signal)
    const gas = gasFrom(record)
    const unsigned = buildSponsoredUserOperation({
      sender: account.address,
      nonce: BigInt(record.entryPointNonce),
      callData: record.callData,
      gas,
      maxFeePerGas: BigInt(record.maxFeePerGas),
      maxPriorityFeePerGas: BigInt(record.maxPriorityFeePerGas),
      paymaster: record.paymaster,
      paymasterData: record.paymasterData,
      authorization,
      approveAmount: BigInt(record.reviewedFeeCapRaw)
    })
    const signature = await this.dependencies.signTypedData({
      walletId: account.walletId,
      chainId: record.chainId,
      address: account.address,
      addressIndex: account.addressIndex,
      typedDataJson: sponsoredUserOperationTypedDataJson({
        chainId: numericChainId(record.chainId),
        entryPoint: EVM_GAS_PAYMENT_PROTOCOL.entryPoint,
        userOperation: unsigned.forHash
      }),
      signal
    })
    if (!/^0x[0-9a-fA-F]{130}$/.test(signature)) {
      throw new EvmGasPaymentError('account-rejected', 'The fee payment was rejected.')
    }
    const signed = buildSponsoredUserOperation({
      sender: account.address,
      nonce: BigInt(record.entryPointNonce),
      callData: record.callData,
      gas,
      maxFeePerGas: BigInt(record.maxFeePerGas),
      maxPriorityFeePerGas: BigInt(record.maxPriorityFeePerGas),
      paymaster: record.paymaster,
      paymasterData: record.paymasterData,
      signature,
      authorization,
      approveAmount: BigInt(record.reviewedFeeCapRaw)
    })
    const userOperationHash = sponsoredUserOperationHash({
      chainId: numericChainId(record.chainId),
      entryPoint: EVM_GAS_PAYMENT_PROTOCOL.entryPoint,
      userOperation: signed.forHash
    }).toLowerCase()
    const persisted: SponsoredPendingRecord = {
      ...record,
      phase: 'signed',
      signedUserOperation: signed.wire,
      userOperationHash,
      segmentId: `${record.id}:origin`,
      submissionStatus: 'signed-pending-broadcast'
    }
    const graph = await this.persistSignedGraph(persisted)
    await this.dependencies.store.put(persisted)
    return this.sendStored(persisted, account, signal, graph)
  }

  private async sendStored(
    record: SponsoredPendingRecord,
    _account: SponsoredAccount,
    signal?: AbortSignal,
    knownGraph?: TransactionGraph
  ): Promise<SponsoredSubmissionResult> {
    if (!record.signedUserOperation || !record.userOperationHash) {
      throw new EvmGasPaymentError('review-changed', 'The transfer changed.')
    }
    const graph = knownGraph ?? (await this.readGraph(record))
    const call = this.workerCall(record.chainId, this.now() + EVM_GAS_SEND_TIMEOUT_MS, { signal })
    try {
      const returned = await this.dependencies.worker.sendUserOperation(
        record.signedUserOperation,
        call
      )
      if (returned.toLowerCase() !== record.userOperationHash) {
        const found = await this.lookup(record, call)
        if (found !== 'accepted') return this.pendingBroadcast(record, graph)
      }
      return this.markBroadcast(record, graph)
    } catch (error) {
      if (error instanceof EvmGasPaymentError && this.isDefinitiveSendFailure(error)) {
        await this.failGraph(graph, record.segmentId, 'invalid')
        throw error
      }
      const found = await this.lookup(record, call).catch(() => 'missing' as const)
      if (found === 'accepted') return this.markBroadcast(record, graph)
      if (found === 'rejected') {
        await this.failGraph(graph, record.segmentId, 'reverted')
        throw new EvmGasPaymentError('worker-policy-rejected', 'The fee payment was rejected.')
      }
      return this.pendingBroadcast(record, graph)
    }
  }

  private async lookup(
    record: SponsoredPendingRecord,
    call: SponsoredWorkerCall
  ): Promise<'accepted' | 'missing' | 'rejected'> {
    const deadline = this.now() + EVM_GAS_UNCERTAIN_LOOKUP_MS
    while (this.now() < deadline) {
      try {
        const receipt = await this.dependencies.worker.getUserOperationReceipt(
          record.userOperationHash ?? '',
          {
            ...call,
            deadlineAt: deadline,
            recordCircuit: false
          }
        )
        if (receipt) return receipt.success ? 'accepted' : 'rejected'
        const status = await this.dependencies.worker.getUserOperationStatus(
          record.userOperationHash ?? '',
          {
            ...call,
            deadlineAt: deadline,
            recordCircuit: false
          }
        )
        if (
          status.state === 'queued' ||
          status.state === 'submitted' ||
          status.state === 'included'
        ) {
          return 'accepted'
        }
        if (status.state === 'rejected') return 'rejected'
        return 'missing'
      } catch (error) {
        if (error instanceof EvmGasPaymentError && !error.retryable) return 'missing'
      }
      if (this.now() >= deadline) break
      await waitForDelayOrAbort(300, call.signal)
    }
    return 'missing'
  }

  private async pendingBroadcast(
    record: SponsoredPendingRecord,
    graph: TransactionGraph
  ): Promise<SponsoredSubmissionResult> {
    const stored = {
      ...record,
      phase: 'signed' as const,
      submissionStatus: 'signed-pending-broadcast' as const
    }
    await this.dependencies.store.put(stored)
    return {
      status: 'signed-pending-broadcast',
      transactionId: record.id,
      userOperationHash: record.userOperationHash ?? '',
      graph
    }
  }

  private async markBroadcast(
    record: SponsoredPendingRecord,
    graph: TransactionGraph
  ): Promise<SponsoredSubmissionResult> {
    const updated = await this.applyGraph(graph, record.segmentId, 'broadcast', {
      externalReference: `user-operation:${record.userOperationHash}`
    })
    const stored = {
      ...record,
      phase: 'submitted' as const,
      submissionStatus: 'broadcast' as const
    }
    await this.dependencies.store.put(stored)
    return {
      status: 'broadcast',
      transactionId: record.id,
      userOperationHash: record.userOperationHash ?? '',
      graph: updated
    }
  }

  private async existingSubmission(
    record: SponsoredPendingRecord
  ): Promise<SponsoredSubmissionResult> {
    if (!record.userOperationHash || !record.submissionStatus) {
      throw new EvmGasPaymentError('review-changed', 'The transfer changed.')
    }
    return {
      status: record.submissionStatus,
      transactionId: record.id,
      userOperationHash: record.userOperationHash,
      graph: await this.readGraph(record)
    }
  }

  private async authorize(
    record: SponsoredPendingRecord,
    account: SponsoredAccount,
    signal?: AbortSignal
  ): Promise<Eip7702Authorization | null> {
    if (!record.authorizationRequired) return null
    const nonce = BigInt(record.eoaNonce)
    const signature = await this.dependencies.signAuthorization(
      {
        chainRef: record.chainId,
        delegateAddress: EVM_GAS_PAYMENT_PROTOCOL.delegate,
        nonce,
        walletId: account.walletId,
        accountId: account.accountId,
        address: account.address,
        addressIndex: account.addressIndex
      },
      { signal }
    )
    if (
      signature.chainId !== numericChainId(record.chainId) ||
      signature.address.toLowerCase() !== EVM_GAS_PAYMENT_PROTOCOL.delegate.toLowerCase() ||
      BigInt(signature.nonce) !== nonce ||
      (signature.yParity !== 0 && signature.yParity !== 1)
    ) {
      throw new EvmGasPaymentError('account-rejected', 'The fee payment was rejected.')
    }
    const expectedHash = hashAuthorization({
      chainId: signature.chainId,
      address: signature.address,
      nonce: signature.nonce
    })
    if (signature.hash.toLowerCase() !== expectedHash.toLowerCase()) {
      throw new EvmGasPaymentError('account-rejected', 'The fee payment was rejected.')
    }
    const recover = this.dependencies.recoverAuthorization ?? recoverSponsoredAuthorizationAddress
    const recovered = await recover({
      chainId: signature.chainId,
      address: signature.address,
      nonce: signature.nonce,
      yParity: signature.yParity,
      r: signature.r,
      s: signature.s
    })
    if (recovered.toLowerCase() !== account.address.toLowerCase()) {
      throw new EvmGasPaymentError('account-rejected', 'The fee payment was rejected.')
    }
    return {
      chainId: signature.chainId,
      address: signature.address,
      nonce: signature.nonce,
      yParity: signature.yParity,
      r: signature.r,
      s: signature.s
    }
  }

  private async persistSignedGraph(record: SponsoredPendingRecord): Promise<TransactionGraph> {
    const assets = await this.dependencies.resolveAssets()
    const numeric = numericChainId(record.chainId).toString()
    const priority = BigInt(record.maxPriorityFeePerGas)
    const maxFee = BigInt(record.maxFeePerGas)
    const gasLimit = BigInt(record.gas.callGasLimit)
    const graph = createEvmTransferGraph({
      prepared: {
        kind: record.transferKind === 'native' ? 'native-transfer' : 'erc20-transfer',
        chainId: parseChainId(record.chainId).id,
        addressIndex: record.addressIndex,
        from: record.address,
        assetId: record.assetId,
        recipient: record.recipient,
        amountRaw: record.amountRaw,
        observedBlockNumber: '0',
        createdAt: record.createdAt,
        transaction: {
          type: 'eip1559',
          chainId: numeric,
          nonce: record.eoaNonce,
          maxFeePerGas: decimal(maxFee),
          maxPriorityFeePerGas: decimal(priority > maxFee ? maxFee : priority),
          gasLimit: decimal(gasLimit === 0n ? 1n : gasLimit),
          to: record.recipient,
          value: record.transferKind === 'native' ? record.amountRaw : '0',
          input: '0x',
          accessList: []
        }
      },
      scope: {
        keyDomainId: parseKeyDomainId(record.walletId),
        accountId: parseAccountId(record.accountId)
      },
      transactionId: parseTransactionId(record.id),
      segmentId: parseTransactionSegmentId(record.segmentId ?? `${record.id}:origin`),
      assets,
      feeAssetId: record.feeTokenAssetId,
      feeLimitRaw: record.reviewedFeeCapRaw,
      submission: {
        kind: 'user-operation',
        userOperationHash: record.userOperationHash ?? '',
        entryPoint: EVM_GAS_PAYMENT_PROTOCOL.entryPoint,
        provider: 'pimlico',
        feeTokenAssetId: record.feeTokenAssetId,
        validUntil: record.validUntil
      }
    })
    const created = await this.dependencies.repository.create(graph)
    if (created.status === 'id-conflict') {
      throw new EvmGasPaymentError('gas-payment-unavailable', 'Fee payment is unavailable.')
    }
    return this.applyGraph(created.graph, record.segmentId, 'signed', {
      externalReference: `user-operation:${record.userOperationHash}`
    })
  }

  private async applyGraph(
    graph: TransactionGraph,
    segmentId: string | undefined,
    status: 'signed' | 'broadcast' | 'failed',
    evidence: { readonly externalReference?: string; readonly transactionHash?: string },
    failureCode?: 'expired' | 'dropped' | 'reverted' | 'invalid'
  ): Promise<TransactionGraph> {
    const origin = graph.segments.find(segment => segment.role === 'origin')
    if (!origin)
      throw new EvmGasPaymentError('gas-payment-unavailable', 'Fee payment is unavailable.')
    const observedAt = Math.max(this.now(), origin.updatedAt)
    const result = await this.dependencies.repository.applySegmentEvent({
      scope: graph.root.scope,
      transactionId: graph.root.id,
      segmentId: parseTransactionSegmentId(segmentId ?? origin.id),
      expectedRootRevision: graph.root.revision,
      expectedSegmentRevision: origin.revision,
      event: {
        id: parseTransactionEventId(`event:evm-gas:${this.dependencies.createId()}`),
        status,
        cause: status === 'failed' ? 'failure' : 'progress',
        observedAt,
        evidence,
        ...(status === 'failed'
          ? { failure: { code: failureCode ?? 'unknown', occurredAt: observedAt } }
          : {})
      }
    })
    if (!result.graph) {
      throw new EvmGasPaymentError('gas-payment-unavailable', 'Fee payment is unavailable.')
    }
    return result.graph
  }

  private async failGraph(
    graph: TransactionGraph,
    segmentId: string | undefined,
    code: 'expired' | 'dropped' | 'reverted' | 'invalid'
  ): Promise<void> {
    if (graph.root.status === 'final' || graph.root.status === 'failed') return
    await this.applyGraph(graph, segmentId, 'failed', {}, code)
  }

  private async readGraph(record: SponsoredPendingRecord): Promise<TransactionGraph> {
    const graph = await this.dependencies.repository.get(
      {
        keyDomainId: parseKeyDomainId(record.walletId),
        accountId: parseAccountId(record.accountId)
      },
      parseTransactionId(record.id)
    )
    if (!graph)
      throw new EvmGasPaymentError('gas-payment-unavailable', 'Fee payment is unavailable.')
    return graph
  }

  private async readDelegation(account: SponsoredAccount, chainId: string, signal?: AbortSignal) {
    await this.dependencies.chain.assertChain(chainId, signal)
    const [code, latestNonce, pendingNonce] = await Promise.all([
      this.dependencies.chain.getCode(chainId, account.address, signal),
      this.dependencies.chain.getNonce(chainId, account.address, 'latest', signal),
      this.dependencies.chain.getNonce(chainId, account.address, 'pending', signal)
    ])
    const delegation = parseDelegationCode(code)
    return {
      delegation,
      decision: assessSponsoredDelegation({
        state: delegation.state,
        latestNonce,
        pendingNonce
      }),
      latestNonce,
      pendingNonce
    }
  }

  private async readTokenState(
    account: SponsoredAccount,
    chainId: string,
    token: EvmGasPaymentToken,
    signal?: AbortSignal
  ): Promise<ChainSnapshot> {
    const delegation = await this.readDelegation(account, chainId, signal)
    const [entryPointNonce, nativeBalance, feeBalance, allowance] = await Promise.all([
      this.dependencies.chain
        .call(
          chainId,
          EVM_GAS_PAYMENT_PROTOCOL.entryPoint,
          encodeEntryPointNonceCall(account.address),
          signal
        )
        .then(decodeWord),
      this.dependencies.chain.getNativeBalance(chainId, account.address, signal),
      this.dependencies.chain
        .call(chainId, token.address, encodeErc20BalanceCall(account.address), signal)
        .then(decodeWord),
      this.dependencies.chain
        .call(
          chainId,
          token.address,
          encodeErc20AllowanceCall(account.address, EVM_GAS_PAYMENT_PROTOCOL.paymaster),
          signal
        )
        .then(decodeWord)
    ])
    return { ...delegation, entryPointNonce, nativeBalance, feeBalance, allowance }
  }

  private assertBalances(
    transfer: ResolvedAsset & { readonly amount: bigint },
    token: EvmGasPaymentToken,
    snapshot: ChainSnapshot,
    fee: bigint
  ): void {
    const sameToken =
      transfer.kind === 'erc20' && transfer.token?.toLowerCase() === token.address.toLowerCase()
    if (sameToken && snapshot.feeBalance < transfer.amount + fee) {
      throw new EvmGasPaymentError(
        'insufficient-token-balance',
        'Not enough of the fee token for the network fee.'
      )
    }
    if (!sameToken && snapshot.feeBalance < fee) {
      throw new EvmGasPaymentError(
        'insufficient-token-balance',
        'Not enough of the fee token for the network fee.'
      )
    }
    if (transfer.kind === 'native' && snapshot.nativeBalance < transfer.amount) {
      throw new EvmGasPaymentError('gas-payment-unavailable', 'Not enough ETH for this transfer.')
    }
  }

  private async resolveTransfer(
    input: SponsoredTransferInput
  ): Promise<ResolvedAsset & { readonly recipient: `0x${string}`; readonly amount: bigint }> {
    if (!input.assetId || !input.recipient || !input.amountRaw || !ADDRESS.test(input.recipient)) {
      throw new EvmGasPaymentError('gas-payment-unavailable', 'Fee payment is unavailable.')
    }
    if (!RAW_AMOUNT.test(input.amountRaw) || BigInt(input.amountRaw) === 0n) {
      throw new EvmGasPaymentError('gas-payment-unavailable', 'Enter an amount to send.')
    }
    const asset = await this.findAsset(input.chainId, input.assetId)
    if (!asset)
      throw new EvmGasPaymentError('gas-payment-unavailable', 'Fee payment is unavailable.')
    return {
      ...asset,
      recipient: input.recipient as `0x${string}`,
      amount: BigInt(input.amountRaw)
    }
  }

  private async resolveStoredTransfer(record: SponsoredPendingRecord): Promise<ResolvedAsset> {
    return {
      assetId: record.assetId,
      kind: record.transferKind,
      ...(record.transferToken ? { token: record.transferToken } : {}),
      symbol: record.feeTokenSymbol,
      decimals: record.feeTokenDecimals
    }
  }

  private async findAsset(chainId: string, assetId: string): Promise<ResolvedAsset | null> {
    const assets = await this.dependencies.resolveAssets()
    const parsed = parseAssetId(assetId)
    if (parsed.chainId !== chainId) return null
    const entry = assets.get(parsed.id) ?? assets.inspect(parsed.id)
    if (!entry || entry.verification === 'blocked') return null
    if (entry.asset.kind === 'native' && entry.asset.namespace === 'slip44') {
      return {
        assetId: entry.asset.id,
        kind: 'native',
        symbol: entry.metadata.symbol,
        decimals: entry.metadata.decimals
      }
    }
    if (entry.asset.namespace !== 'erc20' || !ADDRESS.test(entry.asset.reference)) return null
    return {
      assetId: entry.asset.id,
      kind: 'erc20',
      token: entry.asset.reference as `0x${string}`,
      symbol: entry.metadata.symbol,
      decimals: entry.metadata.decimals
    }
  }

  private tokenByAssetId(chainId: string, assetId: string): EvmGasPaymentToken | null {
    const parsed = parseAssetId(assetId)
    return (
      listEvmGasPaymentTokens(this.dependencies.networkMode, chainId).find(
        token => token.address.toLowerCase() === parsed.reference.toLowerCase()
      ) ?? null
    )
  }

  private feeAssetId(chainId: string, token: EvmGasPaymentToken): string {
    return createAssetId(parseChainId(chainId).id, 'erc20', token.address.toLowerCase())
  }

  private configuredTokens(chainId: string): readonly EvmGasPaymentToken[] {
    return listEvmGasPaymentTokens(this.dependencies.networkMode, chainId)
  }

  private unavailableToken(
    chainId: string,
    token: EvmGasPaymentToken,
    message: string,
    retriable: boolean
  ): SponsoredTokenQuoteView {
    return {
      assetId: this.feeAssetId(chainId, token),
      feeRaw: null,
      tierFeeRaw: {},
      unavailable: { message, retriable }
    }
  }

  private async requireAccount(input: SponsoredTransferInput): Promise<SponsoredAccount> {
    this.assertRequest(input)
    const account = await this.dependencies.loadAccount(input.chainId)
    if (!account || !ADDRESS.test(account.address)) {
      throw new EvmGasPaymentError('gas-payment-unavailable', 'Fee payment is unavailable.')
    }
    if (
      account.keyDomainKind !== 'software' ||
      input.executionMode === 'private' ||
      input.source === 'dapp'
    ) {
      throw new EvmGasPaymentError(
        'account-rejected',
        'Sponsored fees are available for software accounts.'
      )
    }
    return account
  }

  private async requireStoredAccount(
    record: SponsoredPendingRecord,
    signal?: AbortSignal
  ): Promise<SponsoredAccount> {
    const account = await this.requireAccount({
      chainId: record.chainId,
      source: 'extension',
      executionMode: 'main',
      signal
    })
    if (
      account.walletId !== record.walletId ||
      account.accountId !== record.accountId ||
      account.address.toLowerCase() !== record.address.toLowerCase() ||
      record.networkMode !== this.dependencies.networkMode
    ) {
      throw new EvmGasPaymentError('review-changed', 'The transfer changed.')
    }
    return account
  }

  private assertRequest(input: SponsoredTransferInput): void {
    if (!this.dependencies.available()) {
      throw new EvmGasPaymentError('gas-payment-unavailable', 'Fee payment is unavailable.')
    }
    if (!isEvmGasPaymentChainEnabled(this.dependencies.networkMode, input.chainId)) {
      throw new EvmGasPaymentError('gas-payment-unavailable', 'Fee payment is unavailable.')
    }
    if (input.source === 'dapp' || input.executionMode === 'private') {
      throw new EvmGasPaymentError(
        'account-rejected',
        'Sponsored fees are available for software accounts.'
      )
    }
  }

  private workerCall(
    chainId: string,
    deadlineAt: number,
    input: {
      readonly signal?: AbortSignal
      readonly bypassCircuit?: boolean
      readonly latestKey?: string
    }
  ): SponsoredWorkerCall {
    return {
      chainId,
      numericChainId: numericChainId(chainId),
      deadlineAt,
      signal: input.signal,
      ...(input.bypassCircuit ? { bypassCircuit: true } : {}),
      ...(input.latestKey ? { latestKey: input.latestKey } : {})
    }
  }

  private quoteKey(input: SponsoredTransferInput): string {
    return JSON.stringify([
      input.chainId,
      input.assetId ?? '',
      input.recipient ?? '',
      input.amountRaw ?? '',
      input.feeTokenAssetId ?? '',
      input.feeTier ?? 'standard',
      input.phase ?? 'quote'
    ])
  }

  private accountKey(account: SponsoredAccount): string {
    return `${account.walletId}:${account.accountId}`
  }

  private beginAttempt(accountKey: string, key: string, replace: boolean): () => boolean {
    let slot = this.attempts.get(accountKey)
    if (!slot) {
      slot = { key: '', attempt: new LatestAttempt(), id: 0 }
      this.attempts.set(accountKey, slot)
    }
    if (replace || slot.key !== key) {
      slot.key = key
      slot.id = slot.attempt.begin()
    }
    const id = slot.id
    const attempt = slot.attempt
    return () => attempt.isCurrent(id)
  }

  private async lock<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve()
    const run = previous.then(operation, operation)
    this.tails.set(
      key,
      run.then(
        () => undefined,
        () => undefined
      )
    )
    return run
  }

  private reviewView(
    record: SponsoredPendingRecord,
    graph: TransactionGraph | null
  ): SponsoredReviewView {
    const presentation = delegationPresentation(record.delegationState, record.delegate)
    return {
      transactionId: record.id,
      pendingId: record.id,
      payloadFingerprint: record.payloadFingerprint,
      expiresAt: record.expiresAt,
      quotedAt: record.quotedAt,
      feeRaw: record.feeRaw,
      feeTokenAssetId: record.feeTokenAssetId,
      delegation: {
        state: record.delegationState,
        ...(record.delegate ? { delegate: record.delegate } : {})
      },
      graph,
      maxFee: {
        assetId: record.feeTokenAssetId,
        symbol: record.feeTokenSymbol,
        decimals: record.feeTokenDecimals,
        amountRaw: record.feeRaw
      },
      delegationState: record.delegationState,
      ...presentation,
      authorizationRequired: record.authorizationRequired
    }
  }

  private isDefinitiveSendFailure(error: EvmGasPaymentError): boolean {
    return (
      error.code === 'AA21' ||
      error.code === 'AA23' ||
      error.code === 'AA33' ||
      error.code === 'AA34' ||
      error.code === 'AA51' ||
      error.code === 'insufficient-token-balance' ||
      error.code === 'worker-policy-rejected'
    )
  }

  private now(): number {
    return this.dependencies.now()
  }

  private fail(error: unknown): never {
    console.log('ev-gas fail: %o', error)
    if (error instanceof EvmGasPaymentError) {
      this.note(error.code)
      throw error
    }
    if (error instanceof StaleSponsoredResult) {
      throw new EvmGasPaymentError('review-changed', 'The transfer changed.')
    }
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    this.note('gas-quote-unavailable')
    throw new EvmGasPaymentError('gas-quote-unavailable', 'USDC fee quote unavailable.', {
      retryable: true
    })
  }

  private note(code: string): void {
    try {
      this.dependencies.diagnostics?.({
        source: 'background',
        level: 'warn',
        message: `EVM gas payment failed (${code})`,
        timestamp: this.now(),
        sequence: this.sequence++
      })
    } catch {
      // Diagnostics must not replace the payment error.
    }
  }
}
