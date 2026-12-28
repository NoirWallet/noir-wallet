import { NOIR_RECEIVE_REFERRAL, NOIR_SEND_REFERRAL } from '@/config/intents'
import { assertConfidentialQuoteBinding } from '@/core/transactions/confidential-funding-binding'
import type { OneClickViewer } from '@/core/transactions/one-click-order'
import type { ConfidentialFundingApi } from '@/services/clients/near-intents/confidential/funding-api'
import type { ShieldDappCatalog, ShieldCatalogToken } from './catalog'
import { projectShieldDappQuote } from './projection'
import type { ShieldTransferDestination } from './requests'
import { parseShieldAmount } from './routes'

export interface ShieldDappQuoteRequest {
  readonly action: 'receive' | 'transfer'
  readonly amount: string
  readonly swapType?: 'EXACT_INPUT' | 'EXACT_OUTPUT' | 'FLEX_INPUT'
  readonly source: Readonly<{ chainId: string; assetId: string }>
  readonly destination?: ShieldTransferDestination
}

export async function quoteShieldDappRoute(
  input: ShieldDappQuoteRequest,
  options: {
    readonly source: ShieldCatalogToken
    readonly catalog: Pick<ShieldDappCatalog, 'resolveTransferDestinationToken' | 'publicRecipient'>
    readonly signerId: string
    readonly api: Pick<ConfidentialFundingApi, 'quote'>
    readonly now: () => number
    readonly authorizeReceiveQuote: () => Promise<{
      readonly refundTo?: string
      readonly viewer: OneClickViewer
    }>
  }
) {
  const { source, catalog, signerId } = options
  const swapType = input.swapType ?? 'EXACT_INPUT'
  const destination = catalog.resolveTransferDestinationToken(source, input.destination?.chainId)
  const amountRaw = parseShieldAmount(
    input.amount,
    swapType === 'EXACT_OUTPUT' ? destination.decimals : source.decimals
  )
  const confidentialDestination =
    input.destination?.kind === 'confidential' ? input.destination : undefined
  if (
    confidentialDestination &&
    confidentialDestination.accountId.toLowerCase() === signerId.toLowerCase() &&
    destination.chainId === source.chainId
  ) {
    throw new Error('Shield recipient account is invalid.')
  }
  const recipient = confidentialDestination
    ? confidentialDestination.accountId
    : input.destination?.kind === 'public'
      ? catalog.publicRecipient(input.destination.chainId, input.destination.address)
      : signerId
  const amounts = {
    originAsset: source.protocolAssetId,
    destinationAsset: destination.protocolAssetId,
    amountRaw,
    signerId,
    swapType,
    slippageBps: 50,
    dry: false as const
  }
  const request: Parameters<ConfidentialFundingApi['quote']>[0] =
    input.action === 'receive'
      ? {
          ...amounts,
          recipient: signerId,
          depositType: 'ORIGIN_CHAIN' as const,
          refundType: 'ORIGIN_CHAIN' as const,
          recipientType: 'CONFIDENTIAL_INTENTS' as const,
          referral: NOIR_RECEIVE_REFERRAL,
          ...(await options.authorizeReceiveQuote())
        }
      : {
          ...amounts,
          recipient,
          depositType: 'CONFIDENTIAL_INTENTS' as const,
          refundType: 'CONFIDENTIAL_INTENTS' as const,
          recipientType: confidentialDestination ? 'CONFIDENTIAL_INTENTS' : 'DESTINATION_CHAIN',
          referral: NOIR_SEND_REFERRAL
        }
  const quote = await options.api.quote(request)
  const expiresAt = assertConfidentialQuoteBinding(quote, request, options.now())
  try {
    return projectShieldDappQuote({
      action: input.action,
      swapType,
      amountRaw,
      amountInRaw: quote.quote.amountIn,
      amountOutRaw: quote.quote.amountOut,
      ...(quote.quote.minAmountIn ? { minAmountInRaw: quote.quote.minAmountIn } : {}),
      minAmountOutRaw: quote.quote.minAmountOut,
      depositAddress: quote.quote.depositAddress,
      sourceDecimals: source.decimals,
      destinationDecimals: destination.decimals,
      sameAsset: source.protocolAssetId === destination.protocolAssetId,
      expiresAt,
      source: { chainId: source.chainId, assetId: source.assetId, symbol: source.symbol },
      destination: {
        chainId: destination.chainId,
        assetId: destination.assetId,
        symbol: destination.symbol
      }
    })
  } catch {
    throw new Error('Shield quote is invalid.')
  }
}
