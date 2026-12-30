import type { QuoteResult, SwapToken } from '@/core/services/intents-api'
import type { PortfolioReadModel } from '@/core/portfolio'
import type { FeeTier } from '@/config/fee'
import type { Network } from '@/types'
import type { QuoteBinding } from '@/types/wallet'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { createOneClickOrder } from '@/core/services/near-intents/one-click-order'
import {
  createNearIntentsSwapBinding,
  quoteDepositTransferClient,
  submitZcashQuoteDeposit,
  type PreparedQuoteDepositTransfer,
  type QuoteDepositTransferClient,
  type QuoteDepositTransferSubmission,
  type WalletOwnedQuoteAsset
} from '@/popup/services/quote-deposit-transfer-client'
import { zcashWalletRuntimeClient } from '@/popup/services/zcash-wallet-runtime-client'
import type { AccountNetworksView } from '@/popup/services/account-networks-client'
import type { SendTransactionParams, TransactionResult } from '@/popup/hooks/useTransaction'
import type { GasStationDepositTarget } from '@/store/gas-station-store'
import type { DepositEstimate } from '@/core/zcash/fee-policy'
import { resolveGasStationDepositPair, type GasStationZcashDepositSource } from './quote'
import {
  estimateGasStationNativeDepositMaximum,
  estimateGasStationZcashDepositMaximum,
  type GasStationZcashDepositMaximum
} from './maximum'

type DepositTransfer = Extract<PreparedQuoteDepositTransfer, { family: 'evm' | 'near' | 'solana' }>
type DepositQuote = NonNullable<NonNullable<QuoteResult['quoteSuccessResult']>['quote']>
export type GasStationDepositSource = WalletOwnedQuoteAsset | GasStationZcashDepositSource

export interface DepositSendContext {
  readonly network: Network
  readonly walletId: string
  readonly accountId: string
  readonly portfolio: PortfolioReadModel
  readonly catalog: readonly SwapToken[]
  readonly target: GasStationDepositTarget | null
  /** Verified wallet-owned refund address for the selected source. */
  readonly boundRefundAddress: string
  /** Recheck the active wallet, account and network immediately before signing. */
  readonly isActive: () => boolean
  readonly account?: AccountNetworksView | null
  readonly feeTier?: FeeTier
}

export interface DepositSendRequest {
  readonly context: DepositSendContext
  readonly assetId: string
  readonly amountRaw: string
  readonly quote: QuoteResult
  readonly source: GasStationDepositSource
}

export interface PreparedZcashDepositSend {
  readonly family: 'zcash'
  readonly source: GasStationZcashDepositSource
  readonly amountZec: string
  readonly feeZats: string
  readonly fee: string
  readonly payment: Pick<
    SendTransactionParams,
    'marginalFeeZats' | 'feeQuoteId' | 'feeTier' | 'nu8'
  >
  readonly quoteBinding: QuoteBinding
  readonly quote: DepositQuote
  readonly recipient: string
  readonly context: DepositSendContext
  readonly assetId: string
  readonly amountRaw: string
  readonly request: DepositSendRequest
}

export interface PreparedMultichainDepositSend {
  readonly family: 'evm' | 'near' | 'solana'
  readonly prepared: DepositTransfer
  readonly quote: DepositQuote
  readonly recipient: string
  readonly context: DepositSendContext
  readonly assetId: string
  readonly amountRaw: string
  readonly request: DepositSendRequest
}

export type PreparedDepositSend = PreparedMultichainDepositSend | PreparedZcashDepositSend

export type GasStationDepositSubmission =
  | QuoteDepositTransferSubmission
  | Readonly<{
      family: 'zcash'
      value: Awaited<ReturnType<typeof submitZcashQuoteDeposit>>
    }>

interface ZcashDepositSendDependencies {
  readonly estimateDeposit?: (input: {
    sourceAddress: string
    fundingSource: GasStationZcashDepositSource['fundingSource']
    to: string
    amount: string
    feeTier: FeeTier
  }) => Promise<DepositEstimate>
  readonly estimateMaximum?: (input: {
    sourceAddress: string
    fundingSource: GasStationZcashDepositSource['fundingSource']
    to: string
    feeTier: FeeTier
  }) => Promise<GasStationZcashDepositMaximum>
  readonly submit?: typeof submitZcashQuoteDeposit
  readonly sendTransaction?: (
    input: SendTransactionParams
  ) => Promise<TransactionResult | { step: 'sync-required' }>
}

function validate(input: DepositSendRequest): {
  pair: NonNullable<ReturnType<typeof resolveGasStationDepositPair>>
  quote: DepositQuote
} {
  const { context, source } = input
  if (
    context.network !== 'mainnet' ||
    !context.walletId ||
    !context.accountId ||
    context.portfolio.scope.keyDomainId !== context.walletId ||
    context.portfolio.scope.accountId !== context.accountId ||
    !context.isActive() ||
    !context.boundRefundAddress ||
    source.refundAddress !== context.boundRefundAddress ||
    !['evm', 'near', 'solana'].includes(source.family) ||
    source.asset.asset.id !== input.assetId ||
    source.chain.chain.id !== source.asset.asset.chainId ||
    !/^[1-9]\d{0,77}$/.test(input.amountRaw)
  )
    throw new Error('Gas Station deposit account or source has changed')
  // Quote matching already ignores freshness so a stale snapshot can still be reviewed.
  const pair = resolveGasStationDepositPair({
    assetId: input.assetId,
    network: context.network,
    portfolio: context.portfolio,
    catalog: context.catalog,
    target: context.target,
    requireFresh: false
  })
  const held = context.portfolio.assets.filter(asset => asset.asset.id === input.assetId)
  const quote = input.quote.quoteStatus === 'success' ? input.quote.quoteSuccessResult?.quote : null
  if (
    !pair ||
    (source.sourceAssetId !== pair.origin.assetId && source.sourceAssetId !== input.assetId) ||
    held.length !== 1 ||
    held[0].asset.id !== source.asset.asset.id ||
    held[0].asset.chainId !== source.asset.asset.chainId ||
    held[0].metadata.decimals !== source.asset.metadata.decimals ||
    !/^\d+$/.test(held[0].balance.availableRaw) ||
    BigInt(input.amountRaw) > BigInt(held[0].balance.availableRaw) ||
    !/^\d+$/.test(source.asset.balance.availableRaw) ||
    BigInt(input.amountRaw) > BigInt(source.asset.balance.availableRaw) ||
    !/^\d+$/.test(held[0].balance.availableRaw) ||
    BigInt(input.amountRaw) > BigInt(held[0].balance.availableRaw) ||
    !quote ||
    quote.amountIn !== input.amountRaw ||
    !/^[1-9]\d{0,77}$/.test(quote.amountOut) ||
    !/^[1-9]\d{0,77}$/.test(quote.minAmountOut) ||
    BigInt(quote.minAmountOut) > BigInt(quote.amountOut) ||
    !quote.depositAddress ||
    quote.depositMemo ||
    !Number.isSafeInteger(Date.parse(quote.deadline)) ||
    Date.parse(quote.deadline) <= Date.now()
  )
    throw new Error('Gas Station deposit quote is invalid or expired')
  return { pair, quote }
}

function validateZcash(input: DepositSendRequest): {
  pair: NonNullable<ReturnType<typeof resolveGasStationDepositPair>>
  quote: DepositQuote
  source: GasStationZcashDepositSource
} {
  const { context, source } = input
  if (source.family !== 'zcash')
    throw new Error('Gas Station deposit account or source has changed')
  if (
    context.network !== 'mainnet' ||
    !context.walletId ||
    !context.accountId ||
    context.portfolio.scope.keyDomainId !== context.walletId ||
    context.portfolio.scope.accountId !== context.accountId ||
    !context.isActive() ||
    !context.boundRefundAddress ||
    source.refundAddress !== context.boundRefundAddress ||
    source.sourceAddress !== source.refundAddress ||
    source.asset.asset.id !== input.assetId ||
    source.chain.chain.id !== source.asset.asset.chainId ||
    (source.fundingSource !== 'transparent' && source.fundingSource !== 'shielded') ||
    !/^[1-9]\d{0,77}$/.test(input.amountRaw) ||
    !/^\d+$/.test(source.availableRaw) ||
    BigInt(input.amountRaw) > BigInt(source.availableRaw)
  )
    throw new Error('Gas Station deposit account or source has changed')
  // Zcash sync can mark the portfolio stale after a successful quote; spend the reviewed source.
  const pair = resolveGasStationDepositPair({
    assetId: input.assetId,
    network: context.network,
    portfolio: context.portfolio,
    catalog: context.catalog,
    target: context.target,
    requireFresh: false
  })
  const held = context.portfolio.assets.filter(asset => asset.asset.id === input.assetId)
  const quote = input.quote.quoteStatus === 'success' ? input.quote.quoteSuccessResult?.quote : null
  if (
    !pair ||
    source.sourceAssetId !== pair.origin.assetId ||
    held.length !== 1 ||
    held[0].asset.id !== source.asset.asset.id ||
    held[0].asset.chainId !== source.asset.asset.chainId ||
    held[0].metadata.decimals !== source.asset.metadata.decimals ||
    !quote ||
    quote.amountIn !== input.amountRaw ||
    !/^[1-9]\d{0,77}$/.test(quote.amountOut) ||
    !/^[1-9]\d{0,77}$/.test(quote.minAmountOut) ||
    BigInt(quote.minAmountOut) > BigInt(quote.amountOut) ||
    !quote.depositAddress ||
    quote.depositMemo ||
    !Number.isSafeInteger(Date.parse(quote.deadline)) ||
    Date.parse(quote.deadline) <= Date.now()
  )
    throw new Error('Gas Station deposit quote is invalid or expired')
  return { pair, quote, source }
}

function validatePrepared(send: PreparedMultichainDepositSend): void {
  const { prepared, quote, recipient, context } = send
  const current = validate(send.request)
  if (
    current.quote !== quote ||
    current.pair.recipient !== recipient ||
    send.request.source !== prepared.source
  )
    throw new Error('Gas Station deposit request has changed')
  const intent = prepared.review.graph.root.intent
  const binding = intent?.protocol
  const expiresAt = Date.parse(quote.deadline)
  if (
    !context.isActive() ||
    context.network !== 'mainnet' ||
    context.portfolio.scope.keyDomainId !== context.walletId ||
    context.portfolio.scope.accountId !== context.accountId ||
    prepared.source.asset.asset.id !== send.assetId ||
    prepared.source.refundAddress !== context.boundRefundAddress ||
    intent?.primaryAmount?.assetId !== send.assetId ||
    intent.primaryAmount.amountRaw !== send.amountRaw ||
    intent.recipient?.chainId !== prepared.source.chain.chain.id ||
    intent.recipient.address !== quote.depositAddress ||
    intent.feeLimit?.assetId !== prepared.source.networkFeeAsset.asset.id ||
    binding?.provider !== 'near-intents' ||
    binding.kind !== 'swap' ||
    binding.depositAddress !== quote.depositAddress ||
    binding.refundAddress !== context.boundRefundAddress ||
    binding.origin.assetId !== send.assetId ||
    binding.origin.protocolAssetId !==
      resolveGasStationDepositPair({
        assetId: send.assetId,
        network: context.network,
        portfolio: context.portfolio,
        catalog: context.catalog,
        target: context.target,
        requireFresh: false
      })?.origin.assetId ||
    binding.destination.recipient !== recipient ||
    binding.destination.expectedAmountRaw !== quote.amountOut ||
    binding.destination.minimumAmountRaw !== quote.minAmountOut ||
    binding.expiresAt !== expiresAt ||
    !Number.isSafeInteger(expiresAt) ||
    Math.min(expiresAt, prepared.review.review.expiresAt) <= Date.now() ||
    !!quote.depositMemo
  )
    throw new Error('Gas Station deposit review no longer matches the quote or account')
}

function paymentFromEstimate(
  estimate: DepositEstimate,
  feeTier: FeeTier
): PreparedZcashDepositSend['payment'] {
  if ('feeQuote' in estimate) {
    return {
      feeQuoteId: estimate.feeQuote.id,
      marginalFeeZats: Number(estimate.marginalFeeZats),
      feeTier
    }
  }
  return { nu8: estimate.nu8, feeTier }
}

function sameZcashPayment(reviewed: PreparedZcashDepositSend, estimate: DepositEstimate): boolean {
  if (estimate.feeZats !== reviewed.feeZats) return false
  if ('feeQuote' in estimate) {
    return (
      reviewed.payment.feeQuoteId === estimate.feeQuote.id &&
      String(reviewed.payment.marginalFeeZats) === estimate.marginalFeeZats
    )
  }
  return reviewed.payment.nu8?.quoteId === estimate.nu8.quoteId
}

function createZcashQuoteBinding(
  source: GasStationZcashDepositSource,
  pair: NonNullable<ReturnType<typeof resolveGasStationDepositPair>>,
  quote: DepositQuote
): QuoteBinding {
  const viewer = {
    chainFamily: 'zcash' as const,
    walletAddress: source.viewerAddress,
    signingMode:
      source.fundingSource === 'shielded' ? ('derived' as const) : ('transparent' as const)
  }
  return Object.freeze({
    provider: 'near-intents',
    userAction: 'swap',
    isCrossChain: true,
    destinationChain: 'near',
    depositAddress: quote.depositAddress,
    oneClickOrder: createOneClickOrder(quote.depositAddress, undefined, viewer),
    originAsset: pair.origin.assetId,
    destinationAsset: pair.destination.assetId,
    expectedAmountOut: quote.amountOut,
    minAmountOut: quote.minAmountOut,
    recipient: pair.recipient,
    fundingSource: source.fundingSource,
    sourceAddress: source.sourceAddress,
    refundTo: source.refundAddress,
    deadline: Date.parse(quote.deadline)
  })
}

async function prepareZcashDepositSend(
  input: DepositSendRequest,
  dependencies: ZcashDepositSendDependencies
): Promise<PreparedZcashDepositSend> {
  const { pair, quote, source } = validateZcash(input)
  const feeTier = input.context.feeTier ?? 'standard'
  const amountZec = formatBaseUnitDecimalAmount(input.amountRaw, source.asset.metadata.decimals)
  // Estimating the typed amount first would propose an unpayable Max fill of the full balance.
  const estimateMaximum = dependencies.estimateMaximum ?? estimateGasStationZcashDepositMaximum
  const maximum = await estimateMaximum({
    sourceAddress: source.sourceAddress,
    fundingSource: source.fundingSource,
    to: quote.depositAddress,
    feeTier
  })
  if (
    !/^[1-9]\d*$/.test(maximum.maxAmountZats) ||
    BigInt(input.amountRaw) > BigInt(maximum.maxAmountZats)
  )
    throw new Error('Insufficient ZEC balance for the deposit amount and network fee')
  const estimate = await (dependencies.estimateDeposit ?? zcashWalletRuntimeClient.estimateDeposit)(
    {
      sourceAddress: source.sourceAddress,
      fundingSource: source.fundingSource,
      to: quote.depositAddress,
      amount: amountZec,
      feeTier
    }
  )
  if (
    !/^[1-9]\d*$/.test(estimate.feeZats) ||
    BigInt(input.amountRaw) + BigInt(estimate.feeZats) > BigInt(source.availableRaw)
  )
    throw new Error('Insufficient ZEC balance for the deposit amount and network fee')
  return Object.freeze({
    family: 'zcash',
    source,
    amountZec,
    feeZats: estimate.feeZats,
    fee: formatBaseUnitDecimalAmount(estimate.feeZats, source.asset.metadata.decimals),
    payment: paymentFromEstimate(estimate, feeTier),
    quoteBinding: createZcashQuoteBinding(source, pair, quote),
    quote,
    recipient: pair.recipient,
    context: input.context,
    assetId: input.assetId,
    amountRaw: input.amountRaw,
    request: input
  })
}

function validatePreparedZcash(send: PreparedZcashDepositSend): void {
  const current = validateZcash(send.request)
  if (
    current.quote !== send.quote ||
    current.pair.recipient !== send.recipient ||
    send.request.source !== send.source ||
    send.quoteBinding.depositAddress !== send.quote.depositAddress ||
    send.quoteBinding.refundTo !== send.context.boundRefundAddress ||
    send.quoteBinding.expectedAmountOut !== send.quote.amountOut ||
    send.quoteBinding.minAmountOut !== send.quote.minAmountOut ||
    send.quoteBinding.fundingSource !== send.source.fundingSource ||
    send.amountZec !==
      formatBaseUnitDecimalAmount(send.amountRaw, send.source.asset.metadata.decimals) ||
    Date.parse(send.quote.deadline) <= Date.now()
  )
    throw new Error('Gas Station deposit review no longer matches the quote or account')
}

/** Caller must supply an owned source and a freshly verified active account. */
export async function prepareGasStationDepositSend(
  input: DepositSendRequest,
  client: Pick<
    QuoteDepositTransferClient,
    'prepare' | 'approve' | 'reject' | 'estimateMaximum'
  > = quoteDepositTransferClient,
  zcash: ZcashDepositSendDependencies = {}
): Promise<PreparedDepositSend> {
  if (input.source.family === 'zcash') return prepareZcashDepositSend(input, zcash)
  const { pair, quote } = validate(input)
  if (
    (input.source.family === 'evm' || input.source.family === 'near') &&
    input.source.asset.asset.kind === 'native'
  ) {
    // A full native balance cannot pay both the quoted deposit and the network fee.
    const maximumRaw = await estimateGasStationNativeDepositMaximum(
      input.source,
      {
        depositAddress: quote.depositAddress,
        feeTier: input.context.feeTier
      },
      client
    )
    if (BigInt(input.amountRaw) > BigInt(maximumRaw)) {
      throw new Error('Insufficient balance for the deposit amount and network fee')
    }
  }
  const binding = createNearIntentsSwapBinding({
    source: { ...input.source, sourceAssetId: pair.origin.assetId },
    tokenIn: pair.origin,
    tokenOut: pair.destination,
    amountInRaw: input.amountRaw,
    recipient: pair.recipient,
    quote,
    userAction: 'gas-station-deposit'
  })
  let prepared: PreparedQuoteDepositTransfer | undefined
  try {
    prepared = await client.prepare({
      source: input.source,
      depositAddress: quote.depositAddress,
      amountRaw: input.amountRaw,
      nearIntentsBinding: binding,
      executionMode: 'main'
    })
    if (prepared.family === 'bitcoin') throw new Error('Gas Station deposit route is unsupported')
    const send: PreparedMultichainDepositSend = {
      family: prepared.family,
      prepared,
      quote,
      recipient: pair.recipient,
      context: input.context,
      assetId: input.assetId,
      amountRaw: input.amountRaw,
      request: input
    }
    validatePrepared(send)
    return send
  } catch (error) {
    if (prepared) await client.reject(prepared).catch(() => {})
    throw error
  }
}

/** Fail closed before approval; discard the prepared transaction on invalidation or rejection. */
export async function approveGasStationDepositSend(
  send: PreparedDepositSend,
  client: Pick<QuoteDepositTransferClient, 'approve' | 'reject'> = quoteDepositTransferClient,
  zcash: ZcashDepositSendDependencies = {}
): Promise<GasStationDepositSubmission> {
  if (send.family === 'zcash') {
    try {
      validatePreparedZcash(send)
    } catch (error) {
      throw error
    }
    const feeTier = send.context.feeTier ?? 'standard'
    const estimate = await (zcash.estimateDeposit ?? zcashWalletRuntimeClient.estimateDeposit)({
      sourceAddress: send.source.sourceAddress,
      fundingSource: send.source.fundingSource,
      to: send.quote.depositAddress,
      amount: send.amountZec,
      feeTier
    })
    if (!sameZcashPayment(send, estimate)) {
      throw new Error('Network fee changed. Review again.')
    }
    if (!zcash.sendTransaction) throw new Error('Zcash deposit send is unavailable')
    const value = await (zcash.submit ?? submitZcashQuoteDeposit)(
      {
        network: send.context.network,
        walletId: send.context.walletId,
        accountId: send.context.accountId,
        account: send.context.account
      },
      {
        to: send.quote.depositAddress,
        amount: send.amountZec,
        from: send.source.sourceAddress,
        fromType: send.source.fundingSource,
        displayTo: send.recipient,
        quoteBinding: send.quoteBinding,
        monitorParams: {
          depositAddress: send.quote.depositAddress,
          tokenInSymbol: 'ZEC',
          tokenOutSymbol: 'USDC',
          amountOut: formatBaseUnitDecimalAmount(send.quote.amountOut, 6),
          actionName: 'Swap',
          originChain: 'zcash',
          destinationChain: 'near'
        },
        fee: send.fee,
        ...send.payment
      },
      zcash.sendTransaction
    )
    return Object.freeze({ family: 'zcash' as const, value })
  }
  try {
    validatePrepared(send)
  } catch (error) {
    await client.reject(send.prepared).catch(() => {})
    throw error
  }
  return client.approve(send.prepared)
}

export async function rejectGasStationDepositSend(
  send: PreparedDepositSend,
  client: Pick<QuoteDepositTransferClient, 'reject'> = quoteDepositTransferClient
): Promise<void> {
  if (send.family === 'zcash') return
  await client.reject(send.prepared)
}

export function isBroadcastGasStationDeposit(submission: GasStationDepositSubmission): boolean {
  if (submission.family === 'zcash') {
    return (
      submission.value.step === 'success' ||
      submission.value.step === 'pending' ||
      Boolean('txHash' in submission.value && submission.value.txHash)
    )
  }
  return submission.value.status === 'broadcast'
}
