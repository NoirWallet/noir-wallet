import type { QuoteResult } from '@/services/clients/near-intents/one-click/intents-api'
import type { SwapToken } from '@/core/chains/swap-token-catalog'
import type { PortfolioReadModel } from '@/core/portfolio'
import type { Network } from '@/types'
import {
  createNearIntentsSwapBinding,
  quoteDepositTransferClient,
  type PreparedQuoteDepositTransfer,
  type QuoteDepositTransferClient,
  type QuoteDepositTransferSubmission,
  type WalletOwnedQuoteAsset
} from '@/services/swap/quote-deposit-transfer-client'
import type { GasStationDepositTarget } from '@/core/gas-station/deposit-target'
import { resolveGasStationDepositPair } from './deposit-quote'

type DepositTransfer = Extract<PreparedQuoteDepositTransfer, { family: 'evm' | 'near' | 'solana' }>
type DepositQuote = NonNullable<NonNullable<QuoteResult['quoteSuccessResult']>['quote']>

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
}

export interface DepositSendRequest {
  readonly context: DepositSendContext
  readonly assetId: string
  readonly amountRaw: string
  readonly quote: QuoteResult
  readonly source: WalletOwnedQuoteAsset
}

export interface PreparedDepositSend {
  readonly prepared: DepositTransfer
  readonly quote: DepositQuote
  readonly recipient: string
  readonly context: DepositSendContext
  readonly assetId: string
  readonly amountRaw: string
  readonly request: DepositSendRequest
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
  const pair = resolveGasStationDepositPair({
    assetId: input.assetId,
    network: context.network,
    portfolio: context.portfolio,
    catalog: context.catalog,
    target: context.target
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
    source.asset.freshness !== 'fresh' ||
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

function validatePrepared(send: PreparedDepositSend): void {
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
        target: context.target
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

/** Caller must supply an owned source and a freshly verified active account. */
export async function prepareGasStationDepositSend(
  input: DepositSendRequest,
  client: Pick<
    QuoteDepositTransferClient,
    'prepare' | 'approve' | 'reject'
  > = quoteDepositTransferClient
): Promise<PreparedDepositSend> {
  const { pair, quote } = validate(input)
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
    const send: PreparedDepositSend = {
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
  client: Pick<QuoteDepositTransferClient, 'approve' | 'reject'> = quoteDepositTransferClient
): Promise<QuoteDepositTransferSubmission> {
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
  await client.reject(send.prepared)
}
