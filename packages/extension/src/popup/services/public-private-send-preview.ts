import { ZEC_ZCASH_ASSET } from '@/config/intents'
import type { FundingSource, Network } from '@/types/wallet'
import { normalizeZcashTransparentRecipient } from '@/core/zcash/address'
import {
  resolveZcashPrivateSendFunding,
  type ZcashPrivateSendFunding
} from './zcash-send-validation'
import { assertRoutableAssetId } from './send-transfer-model'
import type { PortfolioReadModel } from '@/core/portfolio'
import type { RheaSwapQuoteMode, RheaSwapToken } from '@/core/services/rhea-swap'
import { getSendRouteCostFromAmounts } from './send-route-cost'
import { preferWalletEvmQuoteToken } from '@/core/tokens/evm-swap-token'
import {
  resolveWalletOwnedQuoteAsset,
  resolveWalletSwapSourceToken,
  selectWalletOwnedQuoteAssetExecution
} from '@/popup/services/quote-deposit-transfer-client'
import type { AdditionalReceiveTargetsView } from '@/popup/services/receive-targets-client'
import {
  buildLiveSwapQuoteRequest,
  isConfidentialSwapDestinationSupported
} from '@/popup/services/swap-page-model'

export function resolvePublicPrivateSendQuotePair(input: {
  readonly assetId: string
  readonly chainId: string
  readonly sender: string
  readonly portfolio: PortfolioReadModel
  readonly receiveTargets: AdditionalReceiveTargetsView
  readonly sourceTokens: readonly RheaSwapToken[]
  readonly destinationTokens: readonly RheaSwapToken[]
}): Readonly<{
  sourceToken: RheaSwapToken
  destinationToken: RheaSwapToken
}> | null {
  const requested = resolveWalletSwapSourceToken(
    input.assetId,
    input.sourceTokens,
    input.portfolio,
    input.receiveTargets
  )
  const asset = input.portfolio.assets.find(candidate => candidate.asset.id === input.assetId)
  const catalogToken = input.sourceTokens.find(
    token => token.assetId === requested?.assetId && token.blockchain === requested?.blockchain
  )
  const sourceToken =
    asset?.asset.chainId === input.chainId ? preferWalletEvmQuoteToken(asset, catalogToken) : null
  if (!sourceToken) return null
  const source = resolveWalletOwnedQuoteAsset(sourceToken, input.portfolio, input.receiveTargets)
  const publicSource = source
    ? selectWalletOwnedQuoteAssetExecution(source, 'main', undefined, true)
    : null
  if (
    publicSource?.family !== 'evm' ||
    publicSource.asset.asset.id !== input.assetId ||
    publicSource.chain.chain.id !== input.chainId ||
    publicSource.refundAddress.toLowerCase() !== input.sender.toLowerCase()
  ) {
    return null
  }
  const destinationToken =
    input.destinationTokens.find(
      token =>
        token.assetId === sourceToken.assetId &&
        token.blockchain === sourceToken.blockchain &&
        token.rheaChainId === sourceToken.rheaChainId &&
        token.rheaAddress === sourceToken.rheaAddress &&
        token.decimals === sourceToken.decimals &&
        isConfidentialSwapDestinationSupported(token)
    ) ?? sourceToken
  return Object.freeze({ sourceToken, destinationToken })
}

export function buildZcashPublicPrivateSendPreviewRequest(input: {
  readonly sourceTokens: readonly RheaSwapToken[]
  readonly destinationTokens: readonly RheaSwapToken[]
  readonly amount: string
  readonly sender: string
  readonly fundingSource: FundingSource
  readonly recipient: string
  readonly slippage: number
  readonly quoteMode: RheaSwapQuoteMode
  readonly swapType?: 'EXACT_INPUT' | 'EXACT_OUTPUT'
}): ReturnType<typeof buildLiveSwapQuoteRequest> {
  if (input.fundingSource === 'shielded') return null
  const tokenIn = input.sourceTokens.find(
    token => token.assetId === ZEC_ZCASH_ASSET && token.blockchain === 'zec'
  )
  const tokenOut = input.destinationTokens.find(
    token => token.assetId === ZEC_ZCASH_ASSET && token.blockchain === 'zec'
  )
  return buildLiveSwapQuoteRequest({
    tokenIn: tokenIn ?? null,
    tokenOut: tokenOut ?? null,
    amountIn: input.amount,
    slippage: input.slippage,
    quoteMode: input.quoteMode,
    zcashFundingSource: input.fundingSource,
    refundAddress: input.sender,
    recipientAddress: input.recipient,
    confidentiality: 'basic',
    ...(input.swapType === undefined ? {} : { swapType: input.swapType }),
    blocked: false
  })
}

interface PublicPrivateSendPreviewIdentity {
  readonly network: 'mainnet' | 'testnet'
  readonly walletId: string
  readonly accountId: string
  readonly endpointKey: string
  readonly portfolioWalletId: string
  readonly portfolioAccountId: string
  readonly assetId: string
  readonly assetReference: string
  readonly assetDecimals: number
  readonly chainId: string
  readonly sender: string
  readonly recipient: string
  readonly amountRaw: string
  readonly slippage: number
  readonly quoteMode: RheaSwapQuoteMode
  readonly swapType?: 'EXACT_INPUT' | 'EXACT_OUTPUT'
  readonly feeSelectionKey: string
}

export function createPublicPrivateSendPreviewKey(
  input: PublicPrivateSendPreviewIdentity
): string | null {
  if (
    input.network !== 'mainnet' ||
    !input.walletId ||
    !input.accountId ||
    input.portfolioWalletId !== input.walletId ||
    input.portfolioAccountId !== input.accountId ||
    !input.assetId ||
    !input.assetReference ||
    !input.chainId ||
    !input.sender ||
    !/^0x[0-9a-fA-F]{40}$/.test(input.recipient) ||
    !/^[1-9]\d*$/.test(input.amountRaw) ||
    !Number.isInteger(input.assetDecimals) ||
    input.assetDecimals < 0 ||
    !Number.isFinite(input.slippage)
  ) {
    return null
  }
  return JSON.stringify([
    input.network,
    input.walletId,
    input.accountId,
    input.endpointKey,
    input.assetId,
    input.assetReference,
    input.assetDecimals,
    input.chainId,
    input.sender.toLowerCase(),
    input.recipient,
    input.amountRaw,
    input.slippage,
    input.quoteMode,
    input.swapType ?? 'EXACT_INPUT',
    input.feeSelectionKey
  ])
}

export function buildPublicPrivateSendPreviewRequest(
  input: PublicPrivateSendPreviewIdentity & {
    readonly amount: string
    readonly sourceToken: RheaSwapToken
    readonly destinationToken: RheaSwapToken
  }
) {
  const key = createPublicPrivateSendPreviewKey(input)
  if (
    !key ||
    input.sourceToken.assetId !== input.destinationToken.assetId ||
    input.sourceToken.rheaChainId !== input.destinationToken.rheaChainId ||
    input.sourceToken.rheaAddress !== input.destinationToken.rheaAddress ||
    input.sourceToken.decimals !== input.destinationToken.decimals ||
    !isConfidentialSwapDestinationSupported(input.destinationToken)
  ) {
    return null
  }
  const quote = buildLiveSwapQuoteRequest({
    tokenIn: input.sourceToken,
    tokenOut: input.destinationToken,
    amountIn: input.amount,
    slippage: input.slippage,
    quoteMode: input.quoteMode,
    refundAddress: input.sender,
    recipientAddress: input.recipient,
    confidentiality: 'basic',
    swapType: input.swapType ?? 'EXACT_INPUT',
    blocked: false
  })
  if (!quote || quote.amount !== input.amountRaw) return null
  return Object.freeze({
    key,
    amountRaw: quote.amount,
    request: quote.request
  })
}

export function getPublicPrivateSendRouteCost(input: {
  readonly amountInRaw: string
  readonly estimatedOutRaw: string
  readonly decimals: number
  readonly outputDecimals?: number
}): string | null {
  return getSendRouteCostFromAmounts(input)
}

function isPositiveRouteAmount(amount: string): boolean {
  return /^\d+(?:\.\d+)?$/.test(amount) && /[1-9]/.test(amount)
}

function normalizePublicPrivateSendRecipient(assetId: string, recipient: string): string | null {
  if (assetId === ZEC_ZCASH_ASSET) {
    return normalizeZcashTransparentRecipient(recipient, 'mainnet')
  }
  return /^eip155:[1-9][0-9]*\//.test(assetId) &&
    /^0x[0-9a-fA-F]{40}$/.test(recipient) &&
    !/^0x0{40}$/i.test(recipient)
    ? recipient
    : null
}

type PublicPrivateFunding =
  | ZcashPrivateSendFunding
  | { fundingSource?: never; sourceAddress?: never }
type PublicPrivateSendScope = Readonly<{
  walletId: string
  accountId: string
  network: Network
  assetId: string
}>
type PublicPrivacySwapType = 'EXACT_INPUT' | 'EXACT_OUTPUT'

export function readPublicPrivacySwapType(
  searchParams: URLSearchParams
): PublicPrivacySwapType | undefined | null {
  const values = searchParams.getAll('swapType')
  if (values.length === 0) return undefined
  return values.length === 1 && (values[0] === 'EXACT_INPUT' || values[0] === 'EXACT_OUTPUT')
    ? values[0]
    : null
}

type PublicPrivateSendDraft = Readonly<{
  recipient: string
  amount: string
  maximum: boolean
  sendPrivately: true
  swapType?: PublicPrivacySwapType
}> &
  Readonly<PublicPrivateFunding>

function publicPrivateFunding(
  scope: PublicPrivateSendScope,
  fundingSource: string | undefined,
  sourceAddress: string | undefined
): PublicPrivateFunding | null {
  if (scope.assetId === ZEC_ZCASH_ASSET) {
    return resolveZcashPrivateSendFunding(scope.network, fundingSource, sourceAddress)
  }
  return fundingSource === undefined && sourceAddress === undefined ? {} : null
}

export function buildPublicPrivateSendPath(
  input: {
    readonly recipient: string
    readonly amount: string
    readonly maximum?: boolean
    readonly swapType?: 'EXACT_INPUT' | 'EXACT_OUTPUT'
  } & PublicPrivateSendScope &
    PublicPrivateFunding
): string {
  assertRoutableAssetId(input.assetId)
  const recipient = normalizePublicPrivateSendRecipient(input.assetId, input.recipient)
  const funding = publicPrivateFunding(input, input.fundingSource, input.sourceAddress)
  if (
    !recipient ||
    !isPositiveRouteAmount(input.amount) ||
    !input.walletId ||
    !input.accountId ||
    [input.walletId, input.accountId].some(
      value => value.length > 160 || /[\u0000-\u001f\u007f]/.test(value)
    ) ||
    (input.network !== 'mainnet' && input.network !== 'testnet') ||
    !funding
  ) {
    throw new Error('Invalid Public Confidential Send route')
  }
  const query = new URLSearchParams({
    privateTransfer: '1',
    publicPrivacySend: '1',
    sourceMode: 'main',
    sourceWalletId: input.walletId,
    sourceAccountId: input.accountId,
    sourceNetwork: input.network,
    source: input.assetId,
    recipient,
    amount: input.amount,
    review: '1',
    swapType: input.swapType ?? 'EXACT_INPUT'
  })
  if (funding.fundingSource) query.set('fundingSource', funding.fundingSource)
  if (funding.sourceAddress) query.set('sourceAddress', funding.sourceAddress)
  // ZEC Send has already quoted its Max amount; Review must keep that exact input.
  if (input.maximum && input.assetId !== ZEC_ZCASH_ASSET) query.set('maximum', '1')
  return `/swap?${query.toString()}`
}

function parseScopedPublicPrivacyDraft(
  searchParams: URLSearchParams,
  scope: PublicPrivateSendScope,
  assetKey: 'assetId' | 'source',
  privacyKey: 'sendPrivately' | 'publicPrivacySend'
): PublicPrivateSendDraft | null {
  const required = [
    'sourceWalletId',
    'sourceAccountId',
    'sourceNetwork',
    assetKey,
    'sourceMode',
    privacyKey,
    'recipient',
    'amount'
  ]
  if (required.some(key => searchParams.getAll(key).length !== 1)) return null
  const recipient = normalizePublicPrivateSendRecipient(
    scope.assetId,
    searchParams.get('recipient') ?? ''
  )
  const amount = searchParams.get('amount') ?? ''
  const funding = publicPrivateFunding(
    scope,
    searchParams.get('fundingSource') ?? undefined,
    searchParams.get('sourceAddress') ?? undefined
  )
  const isZec = scope.assetId === ZEC_ZCASH_ASSET
  const from = isZec && privacyKey === 'sendPrivately' ? searchParams.getAll('from') : []
  const swapType = readPublicPrivacySwapType(searchParams)
  if (
    swapType === null ||
    !funding ||
    searchParams.getAll('fundingSource').length > 1 ||
    searchParams.getAll('sourceAddress').length > 1 ||
    (isZec && privacyKey === 'publicPrivacySend' && !searchParams.has('fundingSource')) ||
    (from.length && (from.length > 1 || from[0] !== funding.fundingSource)) ||
    searchParams.get('sourceWalletId') !== scope.walletId ||
    searchParams.get('sourceAccountId') !== scope.accountId ||
    searchParams.get('sourceNetwork') !== scope.network ||
    searchParams.get(assetKey) !== scope.assetId ||
    searchParams.get('sourceMode') !== 'main' ||
    searchParams.get(privacyKey) !== '1' ||
    !recipient ||
    !isPositiveRouteAmount(amount) ||
    (searchParams.has('maximum') && searchParams.get('maximum') !== '1')
  ) {
    return null
  }
  return Object.freeze({
    ...funding,
    recipient,
    amount,
    maximum: searchParams.get('maximum') === '1',
    sendPrivately: true as const,
    ...(swapType === undefined ? {} : { swapType })
  })
}

export function parsePublicPrivateSendDraft(
  searchParams: URLSearchParams,
  scope: PublicPrivateSendScope
): PublicPrivateSendDraft | null {
  return parseScopedPublicPrivacyDraft(searchParams, scope, 'assetId', 'sendPrivately')
}

export function parsePublicPrivateSwapRoute(
  searchParams: URLSearchParams,
  scope: PublicPrivateSendScope
): PublicPrivateSendDraft | null {
  if (
    searchParams.getAll('privateTransfer').length !== 1 ||
    searchParams.get('privateTransfer') !== '1'
  )
    return null
  return parseScopedPublicPrivacyDraft(searchParams, scope, 'source', 'publicPrivacySend')
}
