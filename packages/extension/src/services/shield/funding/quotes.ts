import { NOIR_RECEIVE_REFERRAL, NOIR_SEND_REFERRAL } from '@/config/intents'
import { isAddress } from 'viem'
import { acceptNearDirectDeposit } from '@/core/chains/near/near-incognito-move'
import type { OneClickViewer } from '@/core/transactions/one-click-order'
import { isConfidentialEvmSigner } from '@/core/transactions/confidential-balance'
import {
  chooseConfidentialOneClickViewer,
  confidentialOneClickViewerError,
  NEAR_ML_DSA_VIEWER_UNAVAILABLE,
  type ConfidentialOneClickViewerChoice
} from '@/services/clients/crosschain-dex/protocol'
import { parseChainId, type AssetRegistry } from '@/core/chains/registry'
import {
  CONFIDENTIAL_WITHDRAW_DEFAULT_COUNT,
  CONFIDENTIAL_WITHDRAW_MIN_COUNT,
  assertConfidentialQuoteBinding,
  confidentialQuoteAppFeeBps,
  fingerprintConfidentialValue,
  fingerprintDirectConfidentialApproval,
  splitConfidentialFundingAmount,
  scaleConfidentialBaseAmount,
  type ConfidentialFundingPlan,
  type ConfidentialFundingPreview,
  type ConfidentialQuote,
  type ConfidentialQuoteBinding
} from './model'
import {
  type ConfidentialFundingApi,
  ConfidentialFundingApiError,
  CONFIDENTIAL_QUOTED_FEE_UNREPRESENTABLE_ERROR,
  confidentialQuoteAppFeeUnrepresentable,
  readConfidentialQuoteAppFees
} from '@/services/clients/near-intents/confidential/funding-api'
import {
  assertNearConfidentialDepositAddress,
  isNearChainConfidentialProtocolAsset,
  normalizeNearConfidentialQuote
} from '@/services/clients/near-intents/confidential/near-quote'
import {
  directConfidentialRecipientType,
  directSpendFeesMatch,
  keepsFrozenConfidentialQuote,
  withdrawalReferral,
  type PrepareConfidentialFundingInput
} from './route'

const CLUSTER_DEPOSIT_PREFETCH_MS = 60_000

const MAX_CLUSTER_DEPOSIT_PREFETCHES = 32

export async function resolveShieldDepositQuoteViewer(
  loadChoice: (input: {
    readonly walletId: string
    readonly accountId: string
    readonly nearAccountId: string | null
  }) => Promise<ConfidentialOneClickViewerChoice>,
  scope: { readonly keyDomainId: string; readonly accountId: string },
  identity: { readonly kind: 'evm' | 'near'; readonly address: string },
  nearCluster?: { readonly refundTo: string; readonly sourceNearAccountId: string | null }
): Promise<OneClickViewer> {
  const kind =
    identity.kind === 'near' || identity.kind === 'evm'
      ? identity.kind
      : isConfidentialEvmSigner(identity.address)
        ? 'evm'
        : 'near'
  const principal: OneClickViewer =
    kind === 'evm'
      ? { chainFamily: 'evm', walletAddress: identity.address, signingMode: 'public' }
      : { chainFamily: 'near', walletAddress: identity.address }
  const choiceFor = (nearAccountId: string | null) =>
    loadChoice({ walletId: scope.keyDomainId, accountId: scope.accountId, nearAccountId }).catch(
      () => null
    )

  if (nearCluster) {
    if (
      principal.chainFamily === 'evm' &&
      (await choiceFor(nearCluster.sourceNearAccountId))?.blocked
    )
      return principal
    return { chainFamily: 'near', walletAddress: nearCluster.refundTo }
  }
  if (principal.chainFamily !== 'near') return principal
  const choice = await choiceFor(principal.walletAddress)
  const viewer = chooseConfidentialOneClickViewer(principal, choice)
  if (viewer) return viewer
  throw new Error(
    confidentialOneClickViewerError(principal, choice) ?? NEAR_ML_DSA_VIEWER_UNAVAILABLE
  )
}

export function clusterDepositBinding(
  input: PrepareConfidentialFundingInput,
  signerId: string,
  refundTo: string
) {
  // The NEAR plan carries the confidential principal as signerId and the NEAR
  // sender as refundTo. A failed deposit therefore refunds on NEAR.
  // An EVM-source cluster still refunds the EVM sender and credits the principal.
  return {
    originAsset: input.source.protocolAssetId,
    destinationAsset: input.source.protocolAssetId,
    amountRaw: input.source.amountRaw,
    signerId,
    refundTo,
    recipient: signerId,
    depositType: 'ORIGIN_CHAIN' as const,
    refundType: 'ORIGIN_CHAIN' as const,
    recipientType: 'CONFIDENTIAL_INTENTS' as const,
    slippageBps: input.slippageBps
  }
}

export function quoteDeadline(quote: ConfidentialQuote): number {
  const value = Date.parse(quote.quote.deadline)
  if (!Number.isSafeInteger(value)) throw new Error('Confidential quote deadline is invalid')
  return value
}

function quoteRequestDeadline(quote: ConfidentialQuote): number {
  return Date.parse(String(quote.quoteRequest.deadline ?? ''))
}

function minimumAmountError(error: unknown): error is ConfidentialFundingApiError {
  return (
    error instanceof ConfidentialFundingApiError &&
    error.status !== null &&
    error.status >= 400 &&
    error.status < 500 &&
    /minimum|min amount|too (?:small|low)|below/i.test(error.message)
  )
}

function quotedFeeTooSmall(error: unknown): boolean {
  return error instanceof Error && error.message === CONFIDENTIAL_QUOTED_FEE_UNREPRESENTABLE_ERROR
}

export function confidentialOwnerOrderMatches(
  quote: ConfidentialQuote,
  viewer: OneClickViewer
): boolean {
  const order = quote.oneClickOrder
  return (
    order?.depositAddress === quote.quote.depositAddress &&
    order.viewer?.chainFamily === viewer.chainFamily &&
    order.viewer.walletAddress === viewer.walletAddress &&
    order.viewer.signingMode === viewer.signingMode
  )
}

export class ClusterWithdrawFeeUnrepresentable extends Error {
  constructor() {
    super(CONFIDENTIAL_QUOTED_FEE_UNREPRESENTABLE_ERROR)
  }
}

export class ConfidentialFundingQuotes {
  private readonly clusterDepositPrefetches = new Map<
    string,
    { expiresAt: number; quote: Promise<ConfidentialQuote> }
  >()

  constructor(
    private readonly options: Readonly<{ api: ConfidentialFundingApi; assets: AssetRegistry }>,
    private readonly now: () => number
  ) {}

  async quoteBound(
    input: Parameters<ConfidentialFundingApi['quote']>[0]
  ): Promise<ConfidentialQuote> {
    const normalized = normalizeNearConfidentialQuote(input)
    const quote = await this.options.api.quote(normalized)
    if (isNearChainConfidentialProtocolAsset(normalized.originAsset) && quote.quote.depositMemo) {
      throw new Error('NEAR Shield quote must not include a memo')
    }
    return quote
  }

  assertQuoteBinding(
    quote: ConfidentialQuote,
    binding: Parameters<typeof assertConfidentialQuoteBinding>[1],
    _now?: number
  ): void {
    assertConfidentialQuoteBinding(quote, normalizeNearConfidentialQuote(binding), this.now())
  }

  private async cachedLiveDepositQuote(
    key: string,
    mode: 'prefetch' | 'review',
    fetchQuote: () => Promise<ConfidentialQuote>,
    validate: (quote: ConfidentialQuote) => ConfidentialQuote
  ): Promise<ConfidentialQuote> {
    const cache = this.clusterDepositPrefetches
    for (const [cachedKey, entry] of cache) {
      if (entry.expiresAt <= this.now()) cache.delete(cachedKey)
    }
    const existing = cache.get(key)
    if (existing) {
      try {
        const quote = validate(await existing.quote)
        if (mode === 'review' && cache.get(key) === existing) cache.delete(key)
        return quote
      } catch (error) {
        if (cache.get(key) === existing) cache.delete(key)
        if (mode === 'prefetch') throw error
      }
    }
    if (mode === 'review') return fetchQuote()
    if (cache.size >= MAX_CLUSTER_DEPOSIT_PREFETCHES)
      throw new Error('Cluster deposit prefetch is busy')
    const entry = { expiresAt: this.now() + CLUSTER_DEPOSIT_PREFETCH_MS, quote: fetchQuote() }
    cache.set(key, entry)
    try {
      const quote = await entry.quote
      entry.expiresAt = Math.min(entry.expiresAt, quoteDeadline(quote))
      return quote
    } catch (error) {
      if (cache.get(key) === entry) cache.delete(key)
      throw error
    }
  }

  async prepareWithdrawPreviews(input: {
    readonly sourceAsset: string
    readonly destinationAsset: string
    readonly spendRaw: string
    readonly signerId: string
    readonly recipient: string
    readonly slippageBps: number
    readonly settlement?: 'cluster'
  }): Promise<Readonly<{ amounts: readonly string[]; quotes: readonly ConfidentialQuote[] }>> {
    const refundTo = input.settlement === 'cluster' ? input.signerId : undefined
    const attempt = async (count: number) => {
      const amounts = splitConfidentialFundingAmount(input.spendRaw, count)
      const quotes = await Promise.all(
        amounts.map(amountRaw =>
          this.quoteBound({
            referral: NOIR_SEND_REFERRAL,
            originAsset: input.sourceAsset,
            destinationAsset: input.destinationAsset,
            amountRaw,
            signerId: input.signerId,
            recipient: input.recipient,
            depositType: 'CONFIDENTIAL_INTENTS',
            refundType: 'CONFIDENTIAL_INTENTS',
            recipientType: 'DESTINATION_CHAIN',
            slippageBps: input.slippageBps,
            settlement: input.settlement,
            dry: true,
            refundTo
          })
        )
      )
      quotes.forEach((quote, index) => {
        this.assertQuoteBinding(
          quote,
          {
            originAsset: input.sourceAsset,
            destinationAsset: input.destinationAsset,
            amountRaw: amounts[index],
            signerId: input.signerId,
            recipient: input.recipient,
            depositType: 'CONFIDENTIAL_INTENTS',
            refundType: 'CONFIDENTIAL_INTENTS',
            recipientType: 'DESTINATION_CHAIN',
            slippageBps: input.slippageBps,
            refundTo
          },
          this.now()
        )
      })
      // Retry fewer legs when the quoted fee cannot be represented, same as an undersized split.
      if (quotes.some(confidentialQuoteAppFeeUnrepresentable)) {
        throw new Error(CONFIDENTIAL_QUOTED_FEE_UNREPRESENTABLE_ERROR)
      }
      return Object.freeze({ amounts, quotes: Object.freeze(quotes) })
    }
    try {
      return await attempt(CONFIDENTIAL_WITHDRAW_DEFAULT_COUNT)
    } catch (error) {
      if (quotedFeeTooSmall(error)) return attempt(2)
      if (!minimumAmountError(error)) throw error
      try {
        return await attempt(CONFIDENTIAL_WITHDRAW_MIN_COUNT)
      } catch (fallbackError) {
        if (minimumAmountError(fallbackError)) {
          const match = /amount is too low for bridge,?\s*try at least ([0-9]+)/i.exec(
            fallbackError.message
          )
          if (match?.[1]) {
            const minimum = BigInt(match[1]) * BigInt(CONFIDENTIAL_WITHDRAW_MIN_COUNT)
            throw new ConfidentialFundingApiError(
              `Amount is too low for bridge, try at least ${minimum}`,
              fallbackError.status,
              fallbackError.ambiguous,
              fallbackError.businessCode
            )
          }
        }
        throw fallbackError
      }
    }
  }

  async quoteClusterPreview(
    input: PrepareConfidentialFundingInput,
    options: {
      signerId: string
      recipient: string
      nearDeposit?: { signerId: string; refundTo: string }
      quoteDeposit: () => Promise<ConfidentialQuote>
      assertCurrentAccount: () => Promise<void>
    }
  ): Promise<ConfidentialFundingPreview> {
    let depositQuote: ConfidentialQuote | undefined
    if (input.sourceDomain !== 'shield') {
      if (options.nearDeposit) {
        const { signerId, refundTo } = options.nearDeposit
        const binding = clusterDepositBinding(input, signerId, refundTo)
        depositQuote = await this.quoteBound({
          ...binding,
          referral: NOIR_RECEIVE_REFERRAL,
          dry: true
        })
        this.assertQuoteBinding(depositQuote, binding)
      } else {
        depositQuote = await options.quoteDeposit()
      }
    }
    const previews = await this.quoteClusterWithdrawPreviews(input, {
      depositQuote,
      signerId: options.signerId,
      recipient: options.recipient
    })
    await options.assertCurrentAccount()
    return projectClusterFundingPreview(depositQuote, previews, this.now())
  }

  quoteClusterWithdrawPreviews(
    input: PrepareConfidentialFundingInput,
    options: { depositQuote: ConfidentialQuote | undefined; signerId: string; recipient: string }
  ) {
    return this.prepareWithdrawPreviews({
      sourceAsset: input.source.protocolAssetId,
      destinationAsset: input.destination.protocolAssetId,
      spendRaw: options.depositQuote?.quote.amountOut ?? input.source.amountRaw,
      signerId: options.signerId,
      recipient: options.recipient,
      slippageBps: input.slippageBps,
      settlement: 'cluster'
    })
  }

  async quoteDirectFundingPreview(
    input: PrepareConfidentialFundingInput,
    recipient: string,
    signerId: string
  ) {
    const quotedAmount = this.quotedFundingAmount(input)
    const binding = {
      originAsset: input.source.protocolAssetId,
      destinationAsset: input.destination.protocolAssetId,
      amountRaw: quotedAmount.amountRaw,
      signerId,
      recipient,
      depositType: 'CONFIDENTIAL_INTENTS' as const,
      refundType: 'CONFIDENTIAL_INTENTS' as const,
      recipientType:
        input.operation === 'swap'
          ? ('CONFIDENTIAL_INTENTS' as const)
          : ('DESTINATION_CHAIN' as const),
      slippageBps: input.slippageBps,
      swapType: quotedAmount.swapType
    }
    const quote = await this.quoteBound({
      ...binding,
      referral: withdrawalReferral(input),
      dry: true
    })
    this.assertQuoteBinding(quote, binding, this.now())
    return quote
  }

  async quoteDirectFundingReview(
    input: PrepareConfidentialFundingInput,
    {
      signerId,
      destinationAddress,
      depositRefundTo,
      quotedAmount,
      spendViewer,
      resolveDepositViewer,
      quoteEvmDeposit
    }: {
      signerId: string
      destinationAddress: string
      depositRefundTo: string
      quotedAmount: { amountRaw: string; swapType: 'EXACT_INPUT' | 'EXACT_OUTPUT' }
      spendViewer: OneClickViewer
      resolveDepositViewer: () => Promise<OneClickViewer>
      quoteEvmDeposit: () => Promise<ConfidentialQuote>
    }
  ) {
    const isDeposit = input.operation === 'deposit'
    const isSwap = input.operation === 'swap'
    const isConfidentialTransfer = input.operation === 'confidential-transfer'
    const quote =
      isDeposit && parseChainId(input.source.chainId).namespace === 'eip155'
        ? await quoteEvmDeposit()
        : await this.quoteBound({
            originAsset: input.source.protocolAssetId,
            referral: isDeposit ? NOIR_RECEIVE_REFERRAL : withdrawalReferral(input),
            destinationAsset: isDeposit
              ? input.source.protocolAssetId
              : input.destination.protocolAssetId,
            amountRaw: quotedAmount.amountRaw,
            signerId,
            ...(isDeposit
              ? {
                  refundTo: depositRefundTo,
                  refundType: 'ORIGIN_CHAIN' as const,
                  viewer: await resolveDepositViewer()
                }
              : {
                  refundType: 'CONFIDENTIAL_INTENTS' as const,
                  viewer: spendViewer,
                  swapType: quotedAmount.swapType
                }),
            recipient: isDeposit ? signerId : destinationAddress,
            depositType: isDeposit ? 'ORIGIN_CHAIN' : 'CONFIDENTIAL_INTENTS',
            recipientType:
              isDeposit || isSwap || isConfidentialTransfer
                ? 'CONFIDENTIAL_INTENTS'
                : 'DESTINATION_CHAIN',
            slippageBps: input.slippageBps,
            dry: false
          })
    this.assertQuoteBinding(
      quote,
      {
        originAsset: input.source.protocolAssetId,
        destinationAsset: isDeposit
          ? input.source.protocolAssetId
          : input.destination.protocolAssetId,
        amountRaw: quotedAmount.amountRaw,
        signerId,
        ...(isDeposit ? { refundTo: depositRefundTo } : {}),
        recipient: isDeposit ? signerId : destinationAddress,
        depositType: isDeposit ? 'ORIGIN_CHAIN' : 'CONFIDENTIAL_INTENTS',
        refundType: isDeposit ? 'ORIGIN_CHAIN' : 'CONFIDENTIAL_INTENTS',
        recipientType:
          isDeposit || isSwap || isConfidentialTransfer
            ? 'CONFIDENTIAL_INTENTS'
            : 'DESTINATION_CHAIN',
        slippageBps: input.slippageBps,
        ...(!isDeposit ? { swapType: quotedAmount.swapType } : {})
      },
      this.now()
    )
    if (isDeposit && parseChainId(input.source.chainId).namespace === 'near') {
      if (quote.quote.depositMemo) throw new Error('NEAR Shield quote must not include a memo')
      assertNearConfidentialDepositAddress(quote.quote.depositAddress)
    } else if (isDeposit && !quote.quote.depositAddress) {
      throw new Error('Confidential deposit quote has no destination')
    }
    if (!isDeposit && (quote.quoteRequest.dry !== false || !quote.quote.depositAddress)) {
      throw new Error(
        isConfidentialTransfer
          ? 'Shield transfer quote has no active destination'
          : isSwap || input.purpose === 'native-zec-swap'
            ? 'Shield swap quote has no active destination'
            : 'Shield withdraw quote has no active destination'
      )
    }
    const spendRaw =
      quotedAmount.swapType === 'EXACT_OUTPUT' && !isDeposit
        ? quote.quote.amountIn
        : input.source.amountRaw
    return { quote, spendRaw }
  }

  async quoteLegacyDeposit(
    input: PrepareConfidentialFundingInput,
    signerId: string,
    refundTo: string,
    viewer: OneClickViewer
  ) {
    const depositQuote = await this.quoteBound({
      referral: NOIR_RECEIVE_REFERRAL,
      originAsset: input.source.protocolAssetId,
      destinationAsset: input.source.protocolAssetId,
      amountRaw: input.source.amountRaw,
      signerId,
      recipient: signerId,
      depositType: 'ORIGIN_CHAIN',
      refundType: 'ORIGIN_CHAIN',
      refundTo,
      viewer,
      recipientType: 'CONFIDENTIAL_INTENTS',
      slippageBps: input.slippageBps,
      dry: false
    })
    if (!depositQuote.quote.depositAddress) {
      throw new Error('Confidential deposit quote has no destination')
    }
    this.assertQuoteBinding(
      depositQuote,
      {
        originAsset: input.source.protocolAssetId,
        destinationAsset: input.source.protocolAssetId,
        amountRaw: input.source.amountRaw,
        signerId,
        recipient: signerId,
        depositType: 'ORIGIN_CHAIN',
        refundType: 'ORIGIN_CHAIN',
        recipientType: 'CONFIDENTIAL_INTENTS',
        slippageBps: input.slippageBps
      },
      this.now()
    )
    return depositQuote
  }

  async quoteLegacyWithdraws(plan: ConfidentialFundingPlan) {
    const quotes = await Promise.all(
      plan.splitSourceAmounts.map(sourceAmountRaw =>
        this.quoteBound({
          referral: NOIR_SEND_REFERRAL,
          originAsset: plan.source.protocolAssetId,
          destinationAsset: plan.destination.protocolAssetId,
          amountRaw: sourceAmountRaw,
          signerId: plan.signerId,
          recipient: plan.destination.address,
          depositType: 'CONFIDENTIAL_INTENTS',
          refundType: 'CONFIDENTIAL_INTENTS',
          recipientType: 'DESTINATION_CHAIN',
          slippageBps: plan.slippageBps,
          dry: false
        })
      )
    )
    quotes.forEach((quote, sequence) => {
      this.assertQuoteBinding(
        quote,
        {
          originAsset: plan.source.protocolAssetId,
          destinationAsset: plan.destination.protocolAssetId,
          amountRaw: plan.splitSourceAmounts[sequence],
          signerId: plan.signerId,
          recipient: plan.destination.address,
          depositType: 'CONFIDENTIAL_INTENTS',
          refundType: 'CONFIDENTIAL_INTENTS',
          recipientType: 'DESTINATION_CHAIN',
          slippageBps: plan.slippageBps
        },
        this.now()
      )
      if (
        !quote.quote.depositAddress ||
        quote.quote.amountIn !== plan.splitSourceAmounts[sequence]
      ) {
        throw new Error('Confidential withdraw quote does not match the approved batch')
      }
    })
    const formalExpectedRaw = quotes
      .reduce((sum, quote) => sum + BigInt(quote.quote.amountOut), 0n)
      .toString()
    const formalMinimumRaw = quotes
      .reduce((sum, quote) => sum + BigInt(quote.quote.minAmountOut), 0n)
      .toString()
    if (
      BigInt(formalExpectedRaw) < BigInt(plan.minimumOutputRaw) ||
      BigInt(formalMinimumRaw) < BigInt(plan.minimumOutputRaw)
    )
      return null
    return { quotes, formalExpectedRaw, formalMinimumRaw }
  }

  assertFrozenDirectSpendQuote(plan: ConfidentialFundingPlan): void {
    const quote = plan.swapQuote
    if (!quote) throw new Error('Shield quote is unavailable')
    if (quoteRequestDeadline(quote) <= this.now()) {
      throw new Error('Shield quote has expired')
    }
    this.assertQuoteBinding(quote, this.directSpendQuoteBinding(plan, quote))
    if (
      quote.quoteRequest.swapType === 'EXACT_OUTPUT' &&
      plan.source.amountRaw !== quote.quote.amountIn
    ) {
      throw new Error('Shield quote input does not match the prepared transfer')
    }
  }

  async quoteApprovedDirectSpend(plan: ConfidentialFundingPlan, viewer: OneClickViewer) {
    const frozenQuote =
      keepsFrozenConfidentialQuote(plan) && plan.swapQuote?.quoteRequest.dry === false
        ? plan.swapQuote
        : undefined
    if (plan.purpose === 'native-zec-swap' && !frozenQuote) {
      throw new Error('Native ZEC swap quote is unavailable')
    }
    const quoteInput = this.directSpendQuoteInput(plan, viewer)
    // A frozen review quote without this signer's owner order cannot be signed.
    const quote =
      frozenQuote && confidentialOwnerOrderMatches(frozenQuote, viewer)
        ? frozenQuote
        : await this.quoteBound(quoteInput)
    if (!confidentialOwnerOrderMatches(quote, viewer)) {
      throw new Error('Cluster withdraw quote is missing its owner-scoped status order')
    }
    this.assertQuoteBinding(quote, this.directSpendQuoteBinding(plan, frozenQuote))
    if (!(await directSpendFeesMatch(plan, quote))) {
      throw new Error(
        plan.operation === 'withdraw'
          ? 'Shield withdraw fees changed. Review the transfer again.'
          : 'Shield swap fees changed. Review the transfer again.'
      )
    }
    if (
      !quote.quote.depositAddress ||
      BigInt(quote.quote.amountOut) < BigInt(plan.minimumOutputRaw) ||
      BigInt(quote.quote.minAmountOut) < BigInt(plan.minimumOutputRaw)
    )
      throw new Error('Shield withdraw quote changed. Review the transfer again.')
    return quote
  }

  async quoteApprovedClusterWithdraws(plan: ConfidentialFundingPlan, viewer: OneClickViewer) {
    const approvedMinimum = BigInt(plan.minimumOutputRaw)
    let batch = await this.quoteClusterWithdraws(plan, plan.slippageBps, viewer)
    if (
      plan.requiresDeposit &&
      batch.minimumOutput < approvedMinimum &&
      batch.expectedOutput >= approvedMinimum &&
      batch.expectedOutput > 0n &&
      plan.slippageBps > 0
    ) {
      const affordableSlippageBps = Number(
        ((batch.expectedOutput - approvedMinimum) * 10_000n) / batch.expectedOutput
      )
      batch = await this.quoteClusterWithdraws(
        plan,
        Math.min(affordableSlippageBps, plan.slippageBps - 1),
        viewer
      )
    }
    return batch.minimumOutput < approvedMinimum || batch.expectedOutput < approvedMinimum
      ? null
      : batch
  }

  private async quoteClusterWithdraws(
    plan: ConfidentialFundingPlan,
    slippageBps: number,
    viewer: OneClickViewer
  ) {
    const quotes = await Promise.all(
      plan.splitSourceAmounts.map(sourceAmountRaw =>
        this.quoteBound({
          referral: NOIR_SEND_REFERRAL,
          originAsset: plan.source.protocolAssetId,
          destinationAsset: plan.destination.protocolAssetId,
          amountRaw: sourceAmountRaw,
          signerId: plan.signerId,
          recipient: plan.destination.address,
          depositType: 'CONFIDENTIAL_INTENTS',
          refundType: 'CONFIDENTIAL_INTENTS',
          recipientType: 'DESTINATION_CHAIN',
          slippageBps,
          settlement: 'cluster',
          refundTo: plan.signerId,
          dry: false,
          viewer
        })
      )
    )
    const depositAddresses = new Set<string>()
    quotes.forEach((quote, sequence) => {
      if (!confidentialOwnerOrderMatches(quote, viewer)) {
        throw new Error('Cluster withdraw quote is missing its owner-scoped status order')
      }
      this.assertQuoteBinding(
        quote,
        {
          originAsset: plan.source.protocolAssetId,
          destinationAsset: plan.destination.protocolAssetId,
          amountRaw: plan.splitSourceAmounts[sequence],
          signerId: plan.signerId,
          recipient: plan.destination.address,
          depositType: 'CONFIDENTIAL_INTENTS',
          refundType: 'CONFIDENTIAL_INTENTS',
          recipientType: 'DESTINATION_CHAIN',
          slippageBps,
          refundTo: plan.signerId
        },
        this.now()
      )
      const address = quote.quote.depositAddress.toLowerCase()
      if (!address || depositAddresses.has(address))
        throw new Error('Cluster withdraw quotes must use distinct deposit addresses')
      depositAddresses.add(address)
    })
    if (
      plan.reviewedAppFeesFingerprint &&
      plan.reviewedAppFeesFingerprint !==
        (await fingerprintDirectConfidentialApproval(quotes.map(readConfidentialQuoteAppFees)))
    ) {
      throw new Error('Shield withdraw fees changed. Review the transfer again.')
    }
    if (quotes.some(confidentialQuoteAppFeeUnrepresentable)) {
      throw new ClusterWithdrawFeeUnrepresentable()
    }
    return {
      quotes,
      expectedOutput: quotes.reduce((sum, quote) => sum + BigInt(quote.quote.amountOut), 0n),
      minimumOutput: quotes.reduce((sum, quote) => sum + BigInt(quote.quote.minAmountOut), 0n)
    }
  }

  private directSpendQuoteBinding(plan: ConfidentialFundingPlan, frozenQuote?: ConfidentialQuote) {
    const exactOutput = frozenQuote?.quoteRequest.swapType === 'EXACT_OUTPUT'
    return {
      originAsset: plan.source.protocolAssetId,
      destinationAsset: plan.destination.protocolAssetId,
      amountRaw: exactOutput ? String(frozenQuote.quoteRequest.amount) : plan.source.amountRaw,
      signerId: plan.signerId,
      recipient: plan.destination.address,
      depositType: 'CONFIDENTIAL_INTENTS' as const,
      refundType: 'CONFIDENTIAL_INTENTS' as const,
      recipientType: directConfidentialRecipientType(
        plan.purpose === 'native-zec-swap' ? 'withdraw' : plan.operation
      ),
      slippageBps: plan.slippageBps,
      ...(exactOutput ? { swapType: 'EXACT_OUTPUT' as const } : {})
    }
  }

  directSpendQuoteInput(plan: ConfidentialFundingPlan, viewer: OneClickViewer) {
    return {
      ...this.directSpendQuoteBinding(plan),
      referral: withdrawalReferral(plan),
      dry: false as const,
      viewer
    }
  }

  quotedFundingAmount(input: PrepareConfidentialFundingInput): {
    readonly amountRaw: string
    readonly swapType: 'EXACT_INPUT' | 'EXACT_OUTPUT'
  } {
    if (input.swapType !== 'EXACT_OUTPUT') {
      return { amountRaw: input.source.amountRaw, swapType: 'EXACT_INPUT' }
    }
    const source = this.options.assets.get(input.source.assetId)
    const destination = this.options.assets.get(input.destination.assetId)
    if (!source || !destination) throw new Error('Confidential funding asset catalog changed')
    return {
      amountRaw: scaleConfidentialBaseAmount(
        input.source.amountRaw,
        source.metadata.decimals,
        destination.metadata.decimals
      ),
      swapType: 'EXACT_OUTPUT'
    }
  }

  async clusterDepositQuote(
    input: PrepareConfidentialFundingInput,
    addressIndex: number,
    binding: Omit<ConfidentialQuoteBinding, 'refundType'> & { readonly refundType: 'ORIGIN_CHAIN' },
    depositViewer: OneClickViewer,
    mode: 'prefetch' | 'review'
  ): Promise<ConfidentialQuote> {
    const referral = NOIR_RECEIVE_REFERRAL
    const key = await fingerprintConfidentialValue({
      network: input.network,
      keyDomainId: input.keyDomainId,
      accountId: input.accountId,
      chainId: input.source.chainId,
      assetId: input.source.assetId,
      sourceDomain: input.sourceDomain,
      destinationDomain: input.destinationDomain,
      addressIndex,
      binding,
      referral,
      viewer: depositViewer
    })
    const validate = (quote: ConfidentialQuote) => {
      this.assertQuoteBinding(quote, binding)
      if (quote.quoteRequest.dry !== false) {
        throw new Error('Confidential deposit quote has no destination')
      }
      if (parseChainId(input.source.chainId).namespace === 'near') {
        const accepted = acceptNearDirectDeposit({
          depositAddress: quote.quote.depositAddress,
          depositMemo: quote.quote.depositMemo
        })
        if (!accepted.ok) throw new Error(accepted.error)
      } else if (
        !isAddress(quote.quote.depositAddress) ||
        /^0x0{40}$/i.test(quote.quote.depositAddress)
      ) {
        throw new Error('Confidential deposit quote has no destination')
      }
      return quote
    }
    const fetchQuote = () =>
      this.quoteBound({
        ...binding,
        referral,
        dry: false,
        viewer: depositViewer
      }).then(validate)
    return this.cachedLiveDepositQuote(key, mode, fetchQuote, validate)
  }
}

export function projectDirectFundingPreview(
  quote: ConfidentialQuote,
  now: number
): ConfidentialFundingPreview {
  const requestDeadline = quoteRequestDeadline(quote)
  const expiresAt = Number.isSafeInteger(requestDeadline)
    ? Math.min(quoteDeadline(quote), requestDeadline)
    : quoteDeadline(quote)
  return projectSingleFundingPreview(quote, expiresAt, now)
}

function projectSingleFundingPreview(
  quote: ConfidentialQuote,
  expiresAt: number,
  now: number,
  includeDepositAddress = false
): ConfidentialFundingPreview {
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) {
    throw new Error('Confidential quote has expired')
  }
  const appFeeBps = confidentialQuoteAppFeeBps(quote)
  return Object.freeze({
    amountOutRaw: quote.quote.amountOut,
    amountInRaw: quote.quote.amountIn,
    minimumOutputRaw: quote.quote.minAmountOut,
    expiresAt,
    ...(includeDepositAddress ? { depositAddress: quote.quote.depositAddress } : {}),
    ...(appFeeBps === 0 ? {} : { appFeeBps }),
    ...(validQuoteTimeEstimateSeconds(quote.quote.timeEstimate)
      ? { timeEstimateSeconds: quote.quote.timeEstimate }
      : {})
  })
}

export function projectDepositFundingPreview(
  depositQuote: ConfidentialQuote,
  now: number
): ConfidentialFundingPreview {
  return projectSingleFundingPreview(depositQuote, quoteDeadline(depositQuote), now, true)
}

export function sumFundingQuoteOutputs(quotes: readonly ConfidentialQuote[]) {
  return {
    amountOutRaw: quotes.reduce((sum, quote) => sum + BigInt(quote.quote.amountOut), 0n).toString(),
    minimumOutputRaw: quotes
      .reduce((sum, quote) => sum + BigInt(quote.quote.minAmountOut), 0n)
      .toString()
  }
}

function projectClusterFundingPreview(
  depositQuote: ConfidentialQuote | undefined,
  previews: Readonly<{ quotes: readonly ConfidentialQuote[] }>,
  now: number
): ConfidentialFundingPreview {
  const expiresAt = Math.min(
    ...(depositQuote ? [quoteDeadline(depositQuote)] : []),
    ...previews.quotes.map(quoteDeadline)
  )
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) {
    throw new Error('Confidential quote has expired')
  }
  const quoteTimes = previews.quotes.map(quote => quote.quote.timeEstimate)
  const validWithdrawTimes = quoteTimes.filter(validQuoteTimeEstimateSeconds)
  const depositTime = depositQuote?.quote.timeEstimate
  const timeEstimateSeconds =
    validWithdrawTimes.length === previews.quotes.length &&
    (!depositQuote || validQuoteTimeEstimateSeconds(depositTime))
      ? (depositTime ?? 0) + Math.max(...validWithdrawTimes)
      : undefined
  return Object.freeze({
    ...sumFundingQuoteOutputs(previews.quotes),
    expiresAt,
    ...(timeEstimateSeconds !== undefined && validQuoteTimeEstimateSeconds(timeEstimateSeconds)
      ? { timeEstimateSeconds }
      : {}),
    ...(depositQuote?.quoteRequest.dry === false && depositQuote.quote.depositAddress
      ? { depositAddress: depositQuote.quote.depositAddress }
      : {})
  })
}

export function validQuoteTimeEstimateSeconds(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}
