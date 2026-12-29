import { ZEC_ZCASH_ASSET } from '@/config/intents'
import { parseNearAccountId } from '@/core/chains/near/identifiers'
import {
  decodeNearContractId,
  isNearPortfolioContractId,
  NEAR_MAINNET_CHAIN_ID,
  NEAR_MAINNET_NATIVE_ASSET_ID,
  nearFungibleAssetId
} from '@/core/chains/near/near-portfolio-assets'
import {
  nearDirectCatalogToken,
  nearDirectQuoteAsset,
  nearQuoteCatalogProtocolAssetId
} from '@/core/chains/near/near-incognito-move'
import type { FundingSource, Network } from '@/types/wallet'
import { normalizeZcashTransparentRecipient } from '@/core/zcash/address'
import {
  resolveZcashPrivateSendFunding,
  type ZcashPrivateSendFunding
} from '@/services/send/zcash-send-validation'
import { assertRoutableAssetId } from '@/services/send/asset-route'
import type { PortfolioAssetView, PortfolioChainView, PortfolioReadModel } from '@/core/portfolio'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { quotedDebitRaw, type FeeCoverageSwapType } from '@/services/send/fee-coverage'
import { rheaSwapClient } from '@/services/swap/rhea/rhea-swap-client'
import { getEnabledSwapChains } from '@/services/swap/swap-catalog-loading'
import type { RheaSwapToken } from '@/services/swap/rhea'
import type { RheaSwapQuoteMode } from '@/core/swap/rhea-quote-view'
import { getSendRouteCostFromAmounts } from '@/services/send/send-route-cost'
import { preferWalletEvmQuoteToken } from '@/core/tokens/evm-swap-token'
import {
  resolveWalletOwnedQuoteAsset,
  resolveWalletSwapSourceToken,
  selectWalletOwnedQuoteAssetExecution
} from '@/services/swap/quote-deposit-transfer-client'
import {
  receiveTargetsClient,
  type AdditionalReceiveTargetsView
} from '@/services/account/receive-targets-client'
import {
  buildLiveSwapQuoteRequest,
  isConfidentialSwapDestinationSupported,
  isRheaSwapQuoteFresh
} from '@/services/swap/swap-page-model'

function isNearMainnetPortfolioWalletAsset(assetId: string): boolean {
  if (assetId === NEAR_MAINNET_NATIVE_ASSET_ID) return true
  const marker = '/nep141:'
  const split = assetId.indexOf(marker)
  if (!assetId.startsWith(`${NEAR_MAINNET_CHAIN_ID}/`) || split < 0) return false
  const contractId = decodeNearContractId(assetId.slice(split + marker.length))
  return (
    isNearPortfolioContractId(contractId) &&
    assetId === nearFungibleAssetId(NEAR_MAINNET_CHAIN_ID, contractId)
  )
}

function canonicalNearAccountId(value: string): string | null {
  try {
    const accountId = parseNearAccountId(value)
    return accountId === value ? accountId : null
  } catch {
    return null
  }
}

function sameNearDirectToken(left: RheaSwapToken, right: RheaSwapToken): boolean {
  return (
    left.assetId === right.assetId &&
    left.blockchain === right.blockchain &&
    left.rheaChainId === right.rheaChainId &&
    left.rheaAddress === right.rheaAddress &&
    left.decimals === right.decimals &&
    left.isNative === right.isNative
  )
}

function resolveNearPublicPrivateSendQuotePair(input: {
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
  if (input.chainId !== NEAR_MAINNET_CHAIN_ID) return null
  const asset = input.portfolio.assets.find(candidate => candidate.asset.id === input.assetId)
  if (!asset || asset.asset.chainId !== input.chainId) return null
  const contractId =
    asset.asset.kind === 'token' && asset.asset.reference
      ? decodeNearContractId(asset.asset.reference)
      : ''
  const quoteAsset = nearDirectQuoteAsset({
    ...asset.asset,
    catalogProtocolAssetId: contractId
      ? nearQuoteCatalogProtocolAssetId(contractId, [
          ...input.sourceTokens.map(token => token.assetId),
          ...input.destinationTokens.map(token => token.assetId)
        ])
      : null
  })
  if (!quoteAsset) return null
  const sourceToken = nearDirectCatalogToken(input.sourceTokens, quoteAsset)
  if (!sourceToken || sourceToken.rheaChainId !== 'near') return null
  const source = resolveWalletOwnedQuoteAsset(sourceToken, input.portfolio, input.receiveTargets)
  const publicSource = source
    ? selectWalletOwnedQuoteAssetExecution(source, 'main', undefined, true)
    : null
  if (
    publicSource?.family !== 'near' ||
    publicSource.asset.asset.id !== input.assetId ||
    publicSource.chain.chain.id !== input.chainId ||
    publicSource.refundAddress !== input.sender
  ) {
    return null
  }
  const listedDestination = nearDirectCatalogToken(input.destinationTokens, quoteAsset)
  const destinationToken =
    listedDestination &&
    sameNearDirectToken(listedDestination, sourceToken) &&
    (isConfidentialSwapDestinationSupported(listedDestination) ||
      listedDestination.rheaChainId === 'near')
      ? listedDestination
      : sourceToken
  if (
    !sameNearDirectToken(destinationToken, sourceToken) ||
    (!isConfidentialSwapDestinationSupported(destinationToken) &&
      destinationToken.rheaChainId !== 'near')
  ) {
    return null
  }
  return Object.freeze({ sourceToken, destinationToken })
}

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
  if (input.chainId === NEAR_MAINNET_CHAIN_ID) {
    return resolveNearPublicPrivateSendQuotePair(input)
  }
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
  readonly swapType?: FeeCoverageSwapType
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

interface PublicPrivateSendPreviewContext {
  readonly network: 'mainnet' | 'testnet'
  readonly walletId: string
  readonly accountId: string
  readonly endpointKey: string
  readonly sender: string
  readonly recipient: string
  readonly amountRaw: string
  readonly slippage: number
  readonly quoteMode: RheaSwapQuoteMode
  readonly swapType?: FeeCoverageSwapType
  readonly feeSelectionKey: string
}

export interface PublicPrivateSendPreviewInputs extends PublicPrivateSendPreviewContext {
  readonly amount: string
  readonly portfolio: PortfolioReadModel | null
  readonly chain: PortfolioChainView
  readonly asset: PortfolioAssetView
}

export function resolvePublicPrivateSendPreviewIdentity({
  portfolio,
  chain,
  asset,
  ...context
}: PublicPrivateSendPreviewInputs) {
  return {
    ...context,
    portfolioWalletId: portfolio?.scope.keyDomainId ?? '',
    portfolioAccountId: portfolio?.scope.accountId ?? '',
    assetId: asset.asset.id,
    assetReference: asset.asset.reference,
    assetDecimals: asset.metadata.decimals,
    chainId: chain.chain.id
  }
}

type PublicPrivateSendPreviewIdentity = ReturnType<typeof resolvePublicPrivateSendPreviewIdentity>

export function createPublicPrivateSendPreviewKey(
  input: PublicPrivateSendPreviewIdentity
): string | null {
  const nearMainnet = input.chainId === NEAR_MAINNET_CHAIN_ID
  const sender = nearMainnet ? canonicalNearAccountId(input.sender) : input.sender
  const recipient = nearMainnet
    ? canonicalNearAccountId(input.recipient)
    : /^0x[0-9a-fA-F]{40}$/.test(input.recipient)
      ? input.recipient
      : null
  if (
    input.network !== 'mainnet' ||
    !input.walletId ||
    !input.accountId ||
    input.portfolioWalletId !== input.walletId ||
    input.portfolioAccountId !== input.accountId ||
    !input.assetId ||
    !input.assetReference ||
    !input.chainId ||
    !sender ||
    !recipient ||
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
    nearMainnet ? sender : sender.toLowerCase(),
    recipient,
    input.amountRaw,
    input.slippage,
    input.quoteMode,
    input.swapType ?? 'EXACT_INPUT',
    input.feeSelectionKey
  ])
}

export function buildPublicPrivateSendPreviewRequest(
  input: PublicPrivateSendPreviewIdentity & {
    readonly sourceToken: RheaSwapToken
    readonly destinationToken: RheaSwapToken
  }
) {
  // isConfidentialSwapDestinationSupported lists Zcash and EVM only. NEAR direct quotes use rhea chain "near".
  const nearMainnetDestination =
    input.chainId === NEAR_MAINNET_CHAIN_ID &&
    input.sourceToken.rheaChainId === 'near' &&
    input.destinationToken.rheaChainId === 'near'
  const key = createPublicPrivateSendPreviewKey(input)
  if (
    !key ||
    input.sourceToken.assetId !== input.destinationToken.assetId ||
    input.sourceToken.rheaChainId !== input.destinationToken.rheaChainId ||
    input.sourceToken.rheaAddress !== input.destinationToken.rheaAddress ||
    input.sourceToken.decimals !== input.destinationToken.decimals ||
    !(
      nearMainnetDestination ||
      (input.chainId !== NEAR_MAINNET_CHAIN_ID &&
        isConfidentialSwapDestinationSupported(input.destinationToken))
    )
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

export function discardPublicPrivateSendQuote(handle: string) {
  void rheaSwapClient.discard(handle).catch(() => {})
}

function matchesPreviewRecipient(chainId: string, quoted: string, recipient: string) {
  return chainId === NEAR_MAINNET_CHAIN_ID
    ? quoted === recipient
    : quoted.toLowerCase() === recipient.toLowerCase()
}

export async function loadPublicPrivateSendPreview(
  input: PublicPrivateSendPreviewInputs,
  previewKey: string,
  isCurrent: () => boolean
) {
  const unavailable = 'Confidential route unavailable'
  const { portfolio, chain, asset, sender, recipient, swapType = 'EXACT_INPUT' } = input
  if (!portfolio) throw new Error(unavailable)
  const descriptor = getEnabledSwapChains([chain.chain])[0]
  if (!descriptor) throw new Error(unavailable)
  const [catalog, targets] = await Promise.all([
    rheaSwapClient
      .listTokens({ direction: 'from', tokenListChainIds: [descriptor.tokenListChainId] })
      .catch(() => null),
    receiveTargetsClient.getAdditionalTargets({
      keyDomainId: input.walletId,
      accountId: input.accountId
    })
  ])
  if (!isCurrent()) return null
  if (!targets) throw new Error(unavailable)
  const near = chain.chain.id === NEAR_MAINNET_CHAIN_ID
  const pair = resolvePublicPrivateSendQuotePair({
    assetId: asset.asset.id,
    chainId: chain.chain.id,
    sender,
    portfolio,
    receiveTargets: targets,
    sourceTokens: catalog?.tokens ?? [],
    destinationTokens: catalog?.tokens ?? []
  })
  if (!pair)
    throw new Error(near ? unavailable : 'Wallet asset could not be mapped to a Swap quote.')
  const decimals = asset.metadata.decimals
  const request = buildPublicPrivateSendPreviewRequest({
    ...resolvePublicPrivateSendPreviewIdentity(input),
    ...pair
  })
  if (!request || request.key !== previewKey) throw new Error(unavailable)
  const quote = await rheaSwapClient.quote(request.request, 'public-private-send')
  if (!isCurrent()) {
    discardPublicPrivateSendQuote(quote.quoteHandle)
    return null
  }
  try {
    if (
      !isRheaSwapQuoteFresh(quote) ||
      !matchesPreviewRecipient(chain.chain.id, quote.recipient, recipient) ||
      (swapType === 'EXACT_OUTPUT' && !quote.amountIn)
    ) {
      throw new Error('Quote expired. Try again.')
    }
    const sourceAmountRaw = quotedDebitRaw(swapType, request.amountRaw, quote.amountIn)
    return {
      key: request.key,
      sourceAmountRaw,
      quote,
      routeCost: getPublicPrivateSendRouteCost({
        amountInRaw: sourceAmountRaw,
        estimatedOutRaw: quote.estimatedOut,
        decimals
      }),
      estimatedReceive: formatBaseUnitDecimalAmount(quote.estimatedOut, decimals),
      ...pair,
      swapType,
      requestedAmount: request.amountRaw
    }
  } catch (cause) {
    discardPublicPrivateSendQuote(quote.quoteHandle)
    throw cause
  }
}

export type PublicPrivateSendPreview = NonNullable<
  Awaited<ReturnType<typeof loadPublicPrivateSendPreview>>
>

export function isPublicPrivateSendPreviewCurrent(
  preview: PublicPrivateSendPreview,
  input: PublicPrivateSendPreviewInputs
) {
  return (
    preview.requestedAmount === input.amountRaw &&
    (preview.swapType === 'EXACT_OUTPUT' || preview.sourceAmountRaw === input.amountRaw) &&
    matchesPreviewRecipient(input.chain.chain.id, preview.quote.recipient, input.recipient) &&
    isRheaSwapQuoteFresh(preview.quote)
  )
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

function normalizePublicPrivateSendRecipient(
  { assetId, network }: PublicPrivateSendScope,
  recipient: string
): string | null {
  if (assetId === ZEC_ZCASH_ASSET) {
    return normalizeZcashTransparentRecipient(recipient, 'mainnet')
  }
  if (assetId.startsWith(`${NEAR_MAINNET_CHAIN_ID}/`)) {
    return network === 'mainnet' && isNearMainnetPortfolioWalletAsset(assetId)
      ? canonicalNearAccountId(recipient)
      : null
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
export function readPublicPrivacySwapType(
  searchParams: URLSearchParams
): FeeCoverageSwapType | undefined | null {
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
  swapType?: FeeCoverageSwapType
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
    readonly swapType?: FeeCoverageSwapType
  } & PublicPrivateSendScope &
    PublicPrivateFunding
): string {
  assertRoutableAssetId(input.assetId)
  const recipient = normalizePublicPrivateSendRecipient(input, input.recipient)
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
  const recipient = normalizePublicPrivateSendRecipient(scope, searchParams.get('recipient') ?? '')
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
