import type { PortfolioAssetView, PortfolioChainView, PortfolioReadModel } from '@/core/portfolio'
import { privateIdentityPolicy } from '@/core/accounts/execution-identity'
import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import { addEvmL1FeeWei, type EvmFeeEstimate } from '@/infrastructure/chains/evm'
import type { NetworkFeeTier, TransactionGraph } from '@/core/transactions/domain'
import {
  parseNearIntentsTransactionBinding,
  parseRheaSwapTransactionBinding,
  type NearIntentsTransactionBinding,
  type RheaSwapTransactionBinding
} from '@/core/transactions/domain'
import type { QuoteResult } from '@/services/clients/near-intents/one-click/intents-api'
import type { SwapToken } from '@/core/chains/swap-token-catalog'
import type {
  PrivateQuotePurpose,
  RheaSwapQuoteView,
  RheaSwapEvmCallView,
  RheaSwapReviewView,
  RheaSwapToken
} from '@/services/swap/rhea'
import {
  getRheaSwapQuoteDeadline,
  isPrivateWithdrawPurpose,
  rheaFeePurpose,
  resolveRheaSwapCanonicalAssetId
} from '@/services/swap/rhea'
import {
  getAssetProtocolSourceMappings,
  type AssetProtocolSourceMapping
} from '@/core/prices/asset-market-mappings'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { buildAccountKey } from '@/core/wallet/account-scope'
import { getAccountExecutionCapabilities } from '@/core/wallet/execution-capability'
import { getFundingSourceUnavailableReason } from '@/core/wallet/funding-source'
import { isSidePanelSurface } from '@/lib/extension-display-mode'
import { signWalletPczt, usesWalletSigning } from '@/services/hardware/wallet-signing'
import {
  openHardwareSignAndWait,
  openHardwareSignTab,
  openMultichainHardwareSignTab
} from '@/lib/hardware-tab'
import type {
  SendTransactionParams,
  TransactionResult
} from '@/services/chains/zcash/zcash-transaction-types'
import type { Network } from '@/types/wallet'
import {
  getNetworkExecutionCapabilities,
  type AccountNetworksView
} from '@/services/account/account-networks-client'
import { InsufficientBalanceError } from '@/lib/errors'
import { getEvmNetworkConfigs } from '@/config/networks'
import {
  createAssetId,
  createAssetRegistry,
  createInitialProductChainRegistry,
  getBitcoinChainId,
  getBundledInitialProductAssetDefinitions,
  getZcashChainId,
  parseAssetDisplayMetadata,
  parseAssetId,
  parseChainId
} from '@/core/chains/registry'
import type {
  AdditionalReceiveTargetView,
  AdditionalReceiveTargetsView
} from '@/services/account/receive-targets-client'
import {
  reviewedTransferFactories,
  transferAdapters,
  type ReviewedTransferClients
} from '@/services/chains/transfer-adapters'
import {
  getEvmFeeTierPreviews,
  type NetworkFeePreviews
} from '@/services/send/network-fee-presentation'
import { resolveIntentsEvmAssets } from '@/services/tokens/intents-evm-assets'
import { resolveIntentsEvmChainId } from '@/core/chains/intents-assets'
import { BITCOIN_ADDRESS_POLICY, type BitcoinSupportedAddressType } from '@/core/chains/bitcoin'
import { resolveIntentsWalletAsset } from '@/services/tokens/intents-wallet-assets'
import { selectEvmQuoteAssetExecution } from './evm-quote-asset-execution'
import { selectNearQuoteAssetExecution } from './near-quote-asset-execution'
import { RHEA_SWAP_CHAIN_CATALOG } from '@/core/swap/rhea-swap-request'

export type QuoteDepositExecutionMode = 'main' | 'private'

export function getQuoteDepositCapabilities(
  account: AccountNetworksView | null | undefined,
  network: Network,
  bitcoinAddressType?: BitcoinSupportedAddressType
) {
  const source = account?.active ? account.walletSource : undefined
  const { interactionRequired, zcash } = getAccountExecutionCapabilities(source)
  const bitcoin =
    (source?.kind === 'software' ||
      (source?.kind === 'private-key' && source.bitcoinNetwork === network) ||
      (interactionRequired && bitcoinAddressType === 'p2wpkh')) &&
    BITCOIN_ADDRESS_POLICY.importDiscovery.some(
      target => target.addressType === bitcoinAddressType
    ) &&
    getNetworkExecutionCapabilities(account, getBitcoinChainId(network), 'main', network)
      .transaction
  const supported =
    zcash.supported &&
    getNetworkExecutionCapabilities(account, getZcashChainId(network), 'main', network).transaction
  return { bitcoin, zcash: { ...zcash, supported }, interactionRequired }
}

type DepositOutcome =
  | (TransactionResult & { monitored?: boolean })
  | { step: 'sync-required' }
  | { step: 'interaction-required' }
  | { step: 'refresh-fee' }
  | { step: 'cancelled' }
  | { step: 'timeout' }

export async function submitZcashQuoteDeposit(
  scope: {
    network: Network
    walletId: string
    accountId: string
    account: AccountNetworksView | null | undefined
  },
  payment: SendTransactionParams,
  send: (input: SendTransactionParams) => Promise<TransactionResult | { step: 'sync-required' }>
): Promise<DepositOutcome> {
  const { network, walletId, accountId, account } = scope
  if (!account?.active || account.walletId !== walletId || account.accountId !== accountId) {
    throw new Error('Swap account changed. Review again.')
  }
  const { interactionRequired, zcash } = getQuoteDepositCapabilities(account, network)
  const {
    to,
    amount,
    displayTo,
    quoteBinding,
    monitorParams,
    fromType,
    marginalFeeZats,
    feeQuoteId,
    feeTier
  } = payment
  if (
    !zcash.supported ||
    (fromType === 'bonsai' && !zcash.bonsai) ||
    (interactionRequired &&
      network === 'mainnet' &&
      quoteBinding?.recipientType === 'CONFIDENTIAL_INTENTS' &&
      !zcash.restrictedDestinations)
  ) {
    throw new Error('Zcash funding is unavailable for this account')
  }
  const unavailable = getFundingSourceUnavailableReason(zcash.keySource, fromType)
  if (unavailable) throw new Error(unavailable)
  if (
    !quoteBinding ||
    quoteBinding.depositAddress !== to ||
    (quoteBinding.fundingSource !== undefined && quoteBinding.fundingSource !== fromType) ||
    (monitorParams && monitorParams.depositAddress !== to)
  ) {
    throw new Error('Swap quote changed. Review again.')
  }
  const expectedAccountKey = buildAccountKey(network, walletId, accountId)
  if (!interactionRequired) return send({ ...payment, txType: 'swap', expectedAccountKey })
  if (!feeQuoteId || !marginalFeeZats) return { step: 'refresh-fee' }
  const request = {
    kind: 'swap' as const,
    walletId,
    accountId,
    to,
    amount,
    displayTo,
    quoteBinding,
    monitorParams,
    fundingSource: fromType,
    marginalFeeZats,
    feeQuoteId,
    feeTier
  }
  if (usesWalletSigning(account.walletSource)) {
    const txHash = await signWalletPczt({
      request,
      title: 'Swap',
      network: network === 'testnet' ? 'Zcash Testnet' : 'Zcash'
    })
    return { step: 'success', txHash, accountKey: expectedAccountKey, monitored: true }
  }
  if (!isSidePanelSurface(window.location.search)) {
    await openHardwareSignTab(request)
    return { step: 'interaction-required' }
  }
  const result = await openHardwareSignAndWait(request)
  if (result.status !== 'success') return { step: result.status }
  if (result.accountKey !== expectedAccountKey)
    throw new Error('Swap account changed. Review again.')
  return {
    step: 'success',
    txHash: result.txHash,
    transactionId: result.transactionId,
    accountKey: result.accountKey,
    monitored: true
  }
}

export function quoteDepositSigningRequest(submission: QuoteDepositTransferSubmission) {
  if (
    (submission.family !== 'bitcoin' && submission.family !== 'evm') ||
    submission.value.status !== 'external-signature-required'
  ) {
    throw new Error('Swap signing request is unavailable')
  }
  return { family: submission.family, transactionId: submission.value.transactionId } as const
}

export async function openQuoteDepositInteraction(
  submission: QuoteDepositTransferSubmission,
  fromSidePanel = false
) {
  const { family, transactionId } = quoteDepositSigningRequest(submission)
  return openMultichainHardwareSignTab(transactionId, family, fromSidePanel)
}

interface WalletOwnedQuoteAssetBase {
  readonly sourceAssetId: string
  readonly asset: PortfolioAssetView
  readonly networkFeeAsset: PortfolioAssetView
  readonly chain: PortfolioChainView
  readonly refundAddress: string
}

export type WalletOwnedQuoteAsset = Readonly<
  | (WalletOwnedQuoteAssetBase & { readonly family: 'evm' })
  | (WalletOwnedQuoteAssetBase & { readonly family: 'solana' })
  | (WalletOwnedQuoteAssetBase & { readonly family: 'near' })
  | (WalletOwnedQuoteAssetBase & {
      readonly family: 'bitcoin'
      readonly bitcoinAddressType: BitcoinSupportedAddressType
    })
>

type ReviewedAdapters = {
  [Family in keyof typeof reviewedTransferFactories]: ReturnType<
    (typeof reviewedTransferFactories)[Family]
  >
}
type DepositFamily = keyof ReviewedAdapters

type DepositReview<Family extends DepositFamily> = Awaited<
  ReturnType<ReviewedAdapters[Family]['buildTransaction']>
>
type DepositResult<Family extends DepositFamily> = Awaited<
  ReturnType<ReviewedAdapters[Family]['sendTransaction']>
>

export type PreparedQuoteDepositTransfer<Family extends DepositFamily = DepositFamily> = {
  [Key in Family]: Readonly<{
    family: Key
    source: WalletOwnedQuoteAsset
    review: DepositReview<Key>
  }>
}[Family]

export type QuoteDepositTransferSubmission<Family extends DepositFamily = DepositFamily> = {
  [Key in Family]: Readonly<{ family: Key; value: DepositResult<Key> }>
}[Family]

export async function loadQuoteDepositEvmFeePreviews(
  prepared: Extract<PreparedQuoteDepositTransfer, { family: 'evm' }>,
  executionMode: QuoteDepositExecutionMode,
  reviewedTier?: NetworkFeeTier,
  stationPaysGas = false
): Promise<NetworkFeePreviews> {
  const transaction = prepared.review.graph.root.intent?.evm?.unsignedTransaction
  if (!transaction) return {}

  const { source } = prepared
  const options = {
    feeTier: reviewedTier ?? ('low' as const),
    executionMode,
    ...(stationPaysGas ? { stationPaysGas: true } : {})
  }
  const estimate =
    transaction.input === '0x' && source.asset.asset.kind === 'native'
      ? await transferAdapters.evm.estimateFee(
          {
            assetId: source.asset.asset.id,
            recipient: transaction.to,
            amountRaw: transaction.value
          },
          options
        )
      : await transferAdapters.evm.estimateContractCallFee(
          {
            chainId: source.chain.chain.id,
            contractAddress: transaction.to,
            valueRaw: transaction.value,
            calldata: transaction.input
          },
          options
        )
  return getEvmFeeTierPreviews(estimate, source.networkFeeAsset.metadata, reviewedTier)
}

export interface QuoteDepositMaximum {
  readonly amountRaw: string
  readonly networkFeeRaw: string
  readonly networkFeeSymbol: string
  readonly networkFeeDecimals: number
  readonly expiresAt?: number
  readonly evmFeeEstimate?: EvmFeeEstimate
}

export interface QuoteDepositTransferClient {
  readonly estimateMaximum: (input: {
    readonly source: WalletOwnedQuoteAsset
    readonly depositAddress: string
    readonly feeTier?: NetworkFeeTier
    readonly feeSelection?: EvmFeeSelection
    readonly executionMode?: QuoteDepositExecutionMode
    readonly stationPaysGas?: boolean
    readonly evmTransaction?: RheaSwapEvmCallView
    readonly quotedAmountRaw?: string
  }) => Promise<QuoteDepositMaximum>
  readonly prepare: (input: {
    readonly source: WalletOwnedQuoteAsset
    readonly depositAddress: string
    readonly amountRaw: string
    readonly nearIntentsBinding?: NearIntentsTransactionBinding
    readonly rheaSwapBinding?: RheaSwapTransactionBinding
    readonly feeTier?: NetworkFeeTier
    readonly executionMode?: QuoteDepositExecutionMode
    readonly stationPaysGas?: boolean
  }) => Promise<PreparedQuoteDepositTransfer>
  readonly approve: (
    prepared: PreparedQuoteDepositTransfer
  ) => Promise<QuoteDepositTransferSubmission>
  readonly reject: (prepared: PreparedQuoteDepositTransfer) => Promise<TransactionGraph>
}

type NearIntentsQuote = NonNullable<NonNullable<QuoteResult['quoteSuccessResult']>['quote']>

export function createRheaSwapBinding(input: {
  readonly source: WalletOwnedQuoteAsset
  readonly portfolio: PortfolioReadModel | null
  readonly purpose: PrivateQuotePurpose
  readonly tokenIn: RheaSwapToken
  readonly tokenOut: RheaSwapToken
  readonly quote: RheaSwapQuoteView
  readonly review: RheaSwapReviewView
  readonly confidentiality?: 'basic'
}): RheaSwapTransactionBinding {
  const destination = resolveRheaSwapDestinationIdentity(input.tokenOut, input.portfolio)
  const sourceTarget =
    input.review.execution.kind === 'evm-signature' ||
    input.review.execution.kind === 'solana-transaction'
      ? input.source.refundAddress
      : input.review.execution.target
  if (!sourceTarget) {
    throw new Error('Transfer details are incomplete. Get a new quote.')
  }
  let destinationMetadata
  try {
    destinationMetadata = parseAssetDisplayMetadata({
      name: input.tokenOut.symbol,
      symbol: input.tokenOut.symbol,
      decimals: input.tokenOut.decimals
    })
  } catch {
    // Catalog labels outside wallet display limits must not block a valid quote.
  }
  return parseRheaSwapTransactionBinding({
    schemaVersion: 1,
    provider: 'rhea-cross-chain-dex',
    kind: 'swap',
    ...(rheaFeePurpose(input.purpose) === 'send' ? { userAction: 'transfer' } : {}),
    ...(isPrivateWithdrawPurpose(input.purpose)
      ? { balanceTransfer: 'withdraw', refundDomain: 'shield' }
      : {}),
    quoteHandle: input.quote.quoteHandle,
    executionId: input.review.executionId,
    router: input.review.router,
    sourceTarget,
    sender: input.source.refundAddress,
    originAmountRaw: input.review.amountIn,
    expiresAt: getRheaSwapQuoteDeadline(input.quote),
    // Confidential settlement still crosses the Intents boundary when the
    // source and destination assets are on the same chain.
    isCrossChain: input.review.isCrossChain || input.confidentiality === 'basic',
    origin: {
      chainId: input.source.chain.chain.id,
      assetId: input.source.asset.asset.id,
      protocolChainId: input.tokenIn.rheaChainId,
      protocolAssetId: input.tokenIn.assetId
    },
    destination: {
      chainId: destination.chainId,
      assetId: destination.assetId,
      protocolChainId: input.tokenOut.rheaChainId,
      protocolAssetId: input.tokenOut.assetId,
      recipient: input.quote.recipient,
      expectedAmountRaw: input.review.estimatedOut,
      minimumAmountRaw: input.review.minAmountOut,
      ...(destinationMetadata ? { metadata: destinationMetadata } : {})
    }
  })
}

export function resolveRheaSwapDestinationIdentity(
  token: RheaSwapToken,
  portfolio: PortfolioReadModel | null
): Readonly<{ chainId: string; assetId: string }> {
  const mapped = portfolio
    ? resolveMappedPortfolioAsset(token, portfolio, protocolSourceMappings)
    : null
  if (mapped) {
    return Object.freeze({
      chainId: mapped.asset.asset.chainId,
      assetId: mapped.asset.asset.id
    })
  }
  if (/^[1-9]\d*$/.test(token.rheaChainId)) {
    try {
      const parsed = parseAssetId(token.assetId)
      if (parsed.chainId === `eip155:${token.rheaChainId}`) {
        return Object.freeze({ chainId: parsed.chainId, assetId: parsed.id })
      }
    } catch {
      // Provider protocol IDs are resolved below.
    }
  }
  const canonicalAssetId = resolveRheaSwapCanonicalAssetId(token.assetId, DEFAULT_NETWORK)
  if (canonicalAssetId) {
    return Object.freeze({
      chainId: parseAssetId(canonicalAssetId).chainId,
      assetId: canonicalAssetId
    })
  }
  const chainId = parseChainId(`rhea:${token.tokenListChainId}`).id
  // URI encoding leaves characters such as underscores bare, but CAIP-19 does not.
  const reference = encodeURIComponent(token.assetId).replace(
    /[!'()*_]/g,
    character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  )
  return Object.freeze({
    chainId,
    assetId: createAssetId(chainId, 'rhea', reference)
  })
}

const chains = createInitialProductChainRegistry(DEFAULT_NETWORK)
const assets = createAssetRegistry(
  chains,
  getBundledInitialProductAssetDefinitions(DEFAULT_NETWORK)
)
const protocolSourceMappings = getAssetProtocolSourceMappings(DEFAULT_NETWORK, assets)
function resolveUserEvmPortfolioAsset(
  token: SwapToken,
  portfolio: PortfolioReadModel
): PortfolioAssetView | null {
  if ('rheaChainId' in token) {
    if (typeof token.rheaChainId !== 'string' || !/^[1-9]\d*$/.test(token.rheaChainId)) {
      return null
    }
    const chainId = `eip155:${token.rheaChainId}`
    if (
      !portfolio.chains.some(chain => chain.chain.id === chainId && chain.chain.family === 'evm')
    ) {
      return null
    }
    const native = 'isNative' in token && token.isNative === true
    const contract = token.contractAddress?.toLowerCase()
    return (
      portfolio.assets.find(
        candidate =>
          candidate.asset.chainId === chainId &&
          candidate.metadata.decimals === token.decimals &&
          (native
            ? candidate.asset.kind === 'native'
            : candidate.asset.namespace === 'erc20' &&
              candidate.asset.reference.toLowerCase() === contract)
      ) ?? null
    )
  }
  if (!token.contractAddress || !/^0x[0-9a-fA-F]{40}$/.test(token.contractAddress)) return null
  const contractAddress = token.contractAddress.toLowerCase()
  const candidates = portfolio.assets.filter(
    candidate =>
      candidate.asset.kind === 'token' &&
      candidate.asset.namespace === 'erc20' &&
      candidate.asset.reference.toLowerCase() === contractAddress &&
      candidate.metadata.decimals === token.decimals
  )
  if (candidates.length === 0) return null
  const resolved = resolveIntentsEvmAssets([token], getEvmNetworkConfigs(DEFAULT_NETWORK))[0]
  if (!resolved) return null
  return (
    candidates.find(
      candidate =>
        candidate.asset.chainId === resolved.chainId &&
        candidate.asset.reference.toLowerCase() === resolved.contractAddress
    ) ?? null
  )
}

function resolveReceiveTarget(
  chain: PortfolioChainView,
  targets: AdditionalReceiveTargetsView | null
): AdditionalReceiveTargetView | null {
  if (!targets) return null
  return targets.targets.find(target => target.chain.id === chain.chain.id) ?? null
}

function receiveTargetsMatchPortfolio(
  portfolio: PortfolioReadModel,
  receiveTargets: AdditionalReceiveTargetsView | null
): receiveTargets is AdditionalReceiveTargetsView {
  return (
    receiveTargets !== null &&
    portfolio.scope.keyDomainId === receiveTargets.keyDomainId &&
    portfolio.scope.accountId === receiveTargets.accountId
  )
}

function resolveMappedPortfolioAsset(
  token: SwapToken,
  portfolio: PortfolioReadModel,
  mappings: readonly AssetProtocolSourceMapping[]
): Pick<WalletOwnedQuoteAsset, 'asset' | 'networkFeeAsset' | 'chain' | 'sourceAssetId'> | null {
  const mapping = mappings.find(candidate => candidate.protocolAssetId === token.assetId)
  const protocolAsset = resolveIntentsWalletAsset(token, DEFAULT_NETWORK)
  const asset = mapping
    ? portfolio.assets.find(candidate => candidate.asset.id === mapping.assetId)
    : protocolAsset
      ? portfolio.assets.find(candidate => candidate.asset.id === protocolAsset.assetId)
      : resolveUserEvmPortfolioAsset(token, portfolio)
  if (
    !asset ||
    asset.metadata.decimals !== token.decimals ||
    ('rheaChainId' in token &&
      typeof token.rheaChainId === 'string' &&
      /^[1-9]\d*$/.test(token.rheaChainId) &&
      asset.asset.chainId !== `eip155:${token.rheaChainId}`)
  )
    return null
  const chain = portfolio.chains.find(candidate => candidate.chain.id === asset.asset.chainId)
  if (
    !chain ||
    !Object.prototype.hasOwnProperty.call(routes, chain.chain.family) ||
    chain.chain.capabilities.transaction.status !== 'available'
  ) {
    return null
  }
  const networkFeeAsset = portfolio.assets.find(
    candidate => candidate.asset.chainId === chain.chain.id && candidate.asset.kind === 'native'
  )
  if (!networkFeeAsset) return null
  return Object.freeze({
    asset,
    networkFeeAsset,
    chain,
    sourceAssetId: token.assetId
  })
}

export function resolveWalletOwnedQuoteAsset(
  token: SwapToken,
  portfolio: PortfolioReadModel,
  receiveTargets: AdditionalReceiveTargetsView | null,
  mappings: readonly AssetProtocolSourceMapping[] = protocolSourceMappings
): WalletOwnedQuoteAsset | null {
  if (!receiveTargetsMatchPortfolio(portfolio, receiveTargets)) {
    return null
  }
  const resolved = resolveMappedPortfolioAsset(token, portfolio, mappings)
  if (!resolved) return null
  const receiveTarget = resolveReceiveTarget(resolved.chain, receiveTargets)
  if (!receiveTarget || receiveTarget.kind !== resolved.chain.chain.family) return null
  if (receiveTarget.kind === 'bitcoin') {
    return Object.freeze({
      family: 'bitcoin',
      ...resolved,
      refundAddress: receiveTarget.address,
      bitcoinAddressType: receiveTarget.addressType
    })
  }
  return Object.freeze({
    family: receiveTarget.kind,
    ...resolved,
    refundAddress: receiveTarget.address
  })
}

export function resolvePrivateQuoteAddress(
  target: AdditionalReceiveTargetView | null,
  addresses: ReadonlyMap<string, string>
): string | undefined {
  if (!target || target.kind !== target.chain.family) return undefined
  const address = addresses.get(target.chain.id)
  return privateIdentityPolicy(target.chain)?.isAddress(address, [{ value: target.address }])
    ? address
    : undefined
}

function publicExecution(source: WalletOwnedQuoteAsset, mode: QuoteDepositExecutionMode) {
  return mode === 'main' ? source : null
}

const executionSelectors = {
  evm: selectEvmQuoteAssetExecution,
  near: selectNearQuoteAssetExecution,
  bitcoin: publicExecution,
  solana: publicExecution
} satisfies Record<DepositFamily, unknown>

export function selectWalletOwnedQuoteAssetExecution(
  source: WalletOwnedQuoteAsset,
  mode: QuoteDepositExecutionMode,
  privateAddresses?: ReadonlyMap<string, string>,
  publicOnly = false
): WalletOwnedQuoteAsset | null {
  const privateExecutionAddress = privateAddresses?.get(source.chain.chain.id)
  if (!Object.prototype.hasOwnProperty.call(executionSelectors, source.family)) return null
  return executionSelectors[source.family](source, mode, privateExecutionAddress, publicOnly)
}

export function resolveWalletQuoteReceiveTarget(
  token: SwapToken,
  portfolio: PortfolioReadModel,
  receiveTargets: AdditionalReceiveTargetsView | null,
  mappings: readonly AssetProtocolSourceMapping[] = protocolSourceMappings
): AdditionalReceiveTargetView | null {
  if (!receiveTargetsMatchPortfolio(portfolio, receiveTargets)) return null

  const mapped = resolveMappedPortfolioAsset(token, portfolio, mappings)
  const protocolAsset = resolveIntentsWalletAsset(token, DEFAULT_NETWORK)
  const rheaEvmChain =
    'rheaChainId' in token
      ? RHEA_SWAP_CHAIN_CATALOG.find(
          chain => chain.walletFamily === 'evm' && chain.apiChainId === token.rheaChainId
        )
      : undefined
  const protocolMapping = mappings.find(candidate => candidate.protocolAssetId === token.assetId)
  const mappedChainId =
    mapped?.chain.chain.id ??
    protocolAsset?.chainId ??
    (protocolMapping ? parseAssetId(protocolMapping.assetId).chainId : undefined)
  const rheaChainId = rheaEvmChain ? `eip155:${rheaEvmChain.apiChainId}` : null
  if (rheaChainId && mappedChainId && rheaChainId !== mappedChainId) return null
  const chainId =
    mappedChainId ??
    rheaChainId ??
    resolveIntentsEvmChainId(token.blockchain, getEvmNetworkConfigs(DEFAULT_NETWORK))
  if (!chainId) return null
  return (
    receiveTargets.targets.find(
      target => target.chain.id === chainId && (!rheaChainId || target.kind === 'evm')
    ) ?? null
  )
}

export function resolveWalletSwapSourceToken(
  requestedAssetId: string | null | undefined,
  tokens: readonly SwapToken[],
  portfolio: PortfolioReadModel | null,
  receiveTargets: AdditionalReceiveTargetsView | null,
  mappings: readonly AssetProtocolSourceMapping[] = protocolSourceMappings
): SwapToken | null {
  if (!requestedAssetId) return null
  const mappedProtocolAssetId = mappings.find(
    candidate => candidate.assetId === requestedAssetId
  )?.protocolAssetId
  for (const token of tokens) {
    if (token.assetId === requestedAssetId) return token
    if (token.assetId === mappedProtocolAssetId) return token
    if (!portfolio) continue
    const source = resolveWalletOwnedQuoteAsset(token, portfolio, receiveTargets, mappings)
    if (source?.asset.asset.id === requestedAssetId) return token
  }
  return null
}

export function listWalletSwapSourceTokens<T extends SwapToken>(
  tokens: readonly T[],
  portfolio: PortfolioReadModel | null,
  receiveTargets: AdditionalReceiveTargetsView | null,
  options: {
    readonly includeZcash: boolean
    readonly mappings?: readonly AssetProtocolSourceMapping[]
  }
): readonly T[] {
  const mappings = options.mappings ?? protocolSourceMappings
  return Object.freeze(
    tokens.filter(token => {
      if (token.blockchain === 'zec' || token.blockchain === 'zcash') {
        return options.includeZcash
      }
      return (
        portfolio !== null &&
        resolveWalletOwnedQuoteAsset(token, portfolio, receiveTargets, mappings) !== null
      )
    })
  )
}

export function createNearIntentsSwapBinding(input: {
  readonly source: WalletOwnedQuoteAsset
  readonly destination?: WalletOwnedQuoteAsset
  readonly tokenIn: SwapToken
  readonly tokenOut: SwapToken
  readonly originProtocolAssetId?: string
  readonly amountInRaw: string
  readonly recipient: string
  readonly quote: NearIntentsQuote
  readonly userAction?: 'transfer' | 'gas-station-deposit'
  readonly now?: number
}): NearIntentsTransactionBinding {
  if (
    input.tokenIn.assetId !== input.source.sourceAssetId ||
    input.tokenIn.decimals !== input.source.asset.metadata.decimals ||
    input.quote.amountIn !== input.amountInRaw ||
    input.quote.depositAddress.length === 0
  ) {
    throw new Error('Near Intents quote does not match the wallet source asset')
  }
  const mappedDestination = protocolSourceMappings.find(
    candidate => candidate.protocolAssetId === input.tokenOut.assetId
  )
  const protocolDestination = resolveIntentsWalletAsset(input.tokenOut, DEFAULT_NETWORK)
  const destinationAsset =
    input.destination?.asset ??
    (mappedDestination ? assets.resolve(mappedDestination.assetId) : null)
  const destinationIdentity = destinationAsset
    ? Object.freeze({
        chainId: destinationAsset.asset.chainId,
        assetId: destinationAsset.asset.id,
        decimals: destinationAsset.metadata.decimals
      })
    : protocolDestination
      ? Object.freeze({
          chainId: protocolDestination.chainId,
          assetId: protocolDestination.assetId,
          decimals: input.tokenOut.decimals
        })
      : null
  if (
    !destinationIdentity ||
    (input.destination && input.destination.sourceAssetId !== input.tokenOut.assetId) ||
    destinationIdentity.decimals !== input.tokenOut.decimals
  ) {
    throw new Error('Near Intents destination asset is unavailable or does not match the wallet')
  }
  const expiresAt = Date.parse(input.quote.deadline)
  const now = input.now ?? Date.now()
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) {
    throw new Error('Near Intents quote is expired or has an invalid deadline')
  }
  return parseNearIntentsTransactionBinding({
    schemaVersion: 1,
    provider: 'near-intents',
    kind: 'swap',
    ...(input.userAction ? { userAction: input.userAction } : {}),
    depositAddress: input.quote.depositAddress,
    refundAddress: input.source.refundAddress,
    expiresAt,
    origin: {
      chainId: input.source.chain.chain.id,
      assetId: input.source.asset.asset.id,
      protocolAssetId: input.originProtocolAssetId ?? input.source.sourceAssetId
    },
    destination: {
      chainId: destinationIdentity.chainId,
      assetId: destinationIdentity.assetId,
      protocolAssetId: input.tokenOut.assetId,
      recipient: input.recipient,
      expectedAmountRaw: input.quote.amountOut,
      minimumAmountRaw: input.quote.minAmountOut
    }
  })
}

function assertAmountRaw(value: string): string {
  if (!/^[1-9][0-9]{0,77}$/.test(value)) {
    throw new Error('Quote deposit amount must be a positive base-unit integer')
  }
  return value
}

function evmMaximumFeeRaw(estimate: Pick<EvmFeeEstimate, 'maximumFeeWei' | 'l1FeeWei'>): bigint {
  return BigInt(addEvmL1FeeWei(estimate.maximumFeeWei, estimate.l1FeeWei))
}

type MaximumInput = Parameters<QuoteDepositTransferClient['estimateMaximum']>[0]
type DepositInput = Parameters<QuoteDepositTransferClient['prepare']>[0]

type DepositCapabilities = {
  [Family in DepositFamily]: {
    assertMode?: (mode: QuoteDepositExecutionMode | undefined) => void
    estimateMaximum: (input: MaximumInput, availableRaw: bigint) => Promise<QuoteDepositMaximum>
    buildDeposit: (input: DepositInput) => Promise<DepositReview<Family>>
    sendTransaction: (review: DepositReview<Family>) => Promise<DepositResult<Family>>
    reject: ReviewedAdapters[Family]['reject']
    reviewFee: (
      review: DepositReview<Family>
    ) => { amountRaw: string; requiredNativeRaw?: bigint } | undefined
  }
}

function depositIntent(input: DepositInput) {
  if (!input.nearIntentsBinding)
    throw new Error('This transfer route is unavailable. Get a new quote.')
  return {
    assetId: input.source.asset.asset.id,
    recipient: input.depositAddress,
    amountRaw: input.amountRaw
  }
}

async function calculateEvmMaximum(
  evm: ReviewedAdapters['evm'],
  input: MaximumInput,
  availableRaw: bigint
) {
  const isNative = input.source.asset.asset.kind === 'native'
  // A direct native fee probe must still fit when gas consumes most of the balance.
  const probeAmountRaw = isNative ? '1' : availableRaw.toString()
  const prepareOptions = {
    ...(input.feeSelection === undefined ? {} : { feeSelection: input.feeSelection }),
    ...(input.feeTier === undefined ? {} : { feeTier: input.feeTier }),
    ...(input.executionMode === undefined ? {} : { executionMode: input.executionMode }),
    ...(input.stationPaysGas === true ? { stationPaysGas: true } : {})
  }
  const transaction = input.evmTransaction
  const quotedAmountRaw =
    input.quotedAmountRaw === undefined ? null : BigInt(assertAmountRaw(input.quotedAmountRaw))
  if (
    transaction &&
    (!isNative ||
      `eip155:${transaction.chainId}` !== input.source.chain.chain.id ||
      quotedAmountRaw === null ||
      !/^(0|[1-9][0-9]*)$/.test(transaction.value))
  ) {
    throw new Error('The EVM maximum plan does not match its native source amount')
  }
  const additionalValueRaw =
    transaction && quotedAmountRaw !== null ? BigInt(transaction.value) - quotedAmountRaw : 0n
  if (additionalValueRaw < 0n) {
    throw new Error('The EVM maximum plan does not match its native source amount')
  }
  let estimate =
    transaction && transaction.data !== '0x'
      ? await evm.estimateContractCallFee(
          {
            chainId: input.source.chain.chain.id,
            contractAddress: transaction.to,
            valueRaw: transaction.value,
            calldata: transaction.data
          },
          prepareOptions
        )
      : await evm.estimateFee(
          {
            assetId: input.source.asset.asset.id,
            recipient: transaction?.to ?? input.depositAddress,
            amountRaw: transaction?.value ?? probeAmountRaw
          },
          prepareOptions
        )
  if (isNative && !transaction && estimate.amountIndependent !== true) {
    const initialFee = evmMaximumFeeRaw(estimate)
    const initialMaximum = availableRaw - initialFee - (initialFee + 3n) / 4n
    let candidate = initialMaximum < availableRaw / 2n ? initialMaximum : availableRaw / 2n
    let settled = false
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (candidate <= 0n) break
      const checked = await evm.estimateFee(
        {
          assetId: input.source.asset.asset.id,
          recipient: input.depositAddress,
          amountRaw: candidate.toString()
        },
        prepareOptions
      )
      const fee = evmMaximumFeeRaw(checked)
      const next = availableRaw - fee - (fee + 3n) / 4n
      if (next === candidate) {
        estimate = checked
        settled = true
        break
      }
      candidate = next
    }
    if (!settled) throw new Error('Unable to calculate a spendable EVM maximum')
  }
  const feeRaw = evmMaximumFeeRaw(estimate)
  // Max needs room for a fresh RHEA quote and EVM fee calculation before signing.
  const feeHeadroomRaw = (feeRaw + 3n) / 4n
  const amountRaw = isNative
    ? availableRaw - feeRaw - feeHeadroomRaw - additionalValueRaw
    : availableRaw
  if (amountRaw <= 0n) {
    throw new InsufficientBalanceError(input.source.networkFeeAsset.metadata.symbol)
  }
  return Object.freeze({
    amountRaw: amountRaw.toString(),
    networkFeeRaw: feeRaw.toString(),
    networkFeeSymbol: input.source.networkFeeAsset.metadata.symbol,
    networkFeeDecimals: input.source.networkFeeAsset.metadata.decimals,
    expiresAt: Date.now() + 30_000,
    evmFeeEstimate: estimate
  })
}

function balanceMaximum(
  input: MaximumInput,
  availableRaw: bigint,
  prepaidFeeRaw: string | undefined,
  displayedFeeRaw: string | undefined,
  reserveRaw = 0n
) {
  if (
    prepaidFeeRaw === undefined ||
    displayedFeeRaw === undefined ||
    !/^(0|[1-9][0-9]*)$/.test(prepaidFeeRaw) ||
    !/^(0|[1-9][0-9]*)$/.test(displayedFeeRaw)
  ) {
    throw new Error('The maximum estimate has no valid network fee')
  }
  const amountRaw =
    input.source.asset.asset.kind === 'native'
      ? availableRaw - BigInt(prepaidFeeRaw) - reserveRaw
      : availableRaw
  if (amountRaw <= 0n)
    throw new InsufficientBalanceError(input.source.networkFeeAsset.metadata.symbol)
  return Object.freeze({
    amountRaw: amountRaw.toString(),
    networkFeeRaw: displayedFeeRaw,
    networkFeeSymbol: input.source.networkFeeAsset.metadata.symbol,
    networkFeeDecimals: input.source.networkFeeAsset.metadata.decimals
  })
}

function probeIntent(input: MaximumInput, availableRaw: bigint) {
  return {
    assetId: input.source.asset.asset.id,
    recipient: input.depositAddress,
    amountRaw: input.source.asset.asset.kind === 'native' ? '1' : availableRaw.toString()
  }
}

function bitcoinOptions(input: MaximumInput) {
  return {
    bitcoinAddressType:
      'bitcoinAddressType' in input.source ? input.source.bitcoinAddressType : undefined,
    ...(input.feeTier === undefined ? {} : { feeTier: input.feeTier })
  }
}

const depositFactories = {
  evm: (evm: ReviewedAdapters['evm']): DepositCapabilities['evm'] => ({
    ...evm,
    estimateMaximum: (input, availableRaw) => calculateEvmMaximum(evm, input, availableRaw),
    buildDeposit: input =>
      evm.buildTransaction(depositIntent(input), {
        nearIntentsBinding: input.nearIntentsBinding,
        ...(input.feeTier === undefined ? {} : { feeTier: input.feeTier }),
        ...(input.executionMode === undefined ? {} : { executionMode: input.executionMode })
      })
  }),
  solana: (solana: ReviewedAdapters['solana']): DepositCapabilities['solana'] => ({
    ...solana,
    estimateMaximum: (input, availableRaw) =>
      solana.probe([probeIntent(input, availableRaw)], review => {
        const feeRaw = solana.reviewFee(review)?.amountRaw
        return balanceMaximum(input, availableRaw, feeRaw, feeRaw)
      }),
    buildDeposit: input =>
      solana.buildTransaction(depositIntent(input), {
        nearIntentsBinding: input.nearIntentsBinding
      })
  }),
  near: (near: ReviewedAdapters['near']): DepositCapabilities['near'] => ({
    ...near,
    estimateMaximum: (input, availableRaw) => {
      const intent = probeIntent(input, availableRaw)
      return near.probe([intent], review => {
        const actions = review.review.summary.fields.actions
        const actionDepositRaw = actions.reduce(
          (total, action) =>
            total + (action.kind === 'function-call' ? BigInt(action.depositYocto) : 0n),
          0n
        )
        const attachedDepositRaw =
          actionDepositRaw > BigInt(intent.amountRaw)
            ? actionDepositRaw - BigInt(intent.amountRaw)
            : 0n
        const feeRaw = review.debit.maximumFeeRaw
        return balanceMaximum(
          input,
          availableRaw,
          feeRaw,
          review.graph.root.intent?.networkFee?.amountRaw ?? feeRaw,
          BigInt(review.debit.storageReserveRaw) + attachedDepositRaw
        )
      })
    },
    buildDeposit: input =>
      near.buildTransaction(depositIntent(input), {
        nearIntentsBinding: input.nearIntentsBinding,
        ...(input.stationPaysGas === true ? { stationPaysGas: true } : {})
      })
  }),
  bitcoin: (bitcoin: ReviewedAdapters['bitcoin']): DepositCapabilities['bitcoin'] => ({
    ...bitcoin,
    assertMode: mode => {
      if (mode === 'private') throw new Error('Bitcoin quote deposits require a public account')
    },
    estimateMaximum: input =>
      bitcoin.probe(
        [{ recipient: input.depositAddress, amount: { mode: 'max' } }, bitcoinOptions(input)],
        review => {
          const amountRaw = review.graph.root.intent?.primaryAmount?.amountRaw
          const networkFeeRaw = bitcoin.reviewFee(review)?.amountRaw
          if (networkFeeRaw === undefined || amountRaw === undefined || BigInt(amountRaw) <= 0n) {
            throw new Error('The Bitcoin maximum estimate has an invalid signing summary')
          }
          return Object.freeze({
            amountRaw,
            networkFeeRaw,
            networkFeeSymbol: input.source.networkFeeAsset.metadata.symbol,
            networkFeeDecimals: input.source.networkFeeAsset.metadata.decimals
          })
        }
      ),
    buildDeposit: input =>
      bitcoin.buildTransaction(
        {
          recipient: input.depositAddress,
          amount: { mode: 'exact', valueSats: input.amountRaw }
        },
        {
          ...bitcoinOptions(input),
          nearIntentsBinding: input.nearIntentsBinding,
          rheaSwapBinding: input.rheaSwapBinding
        }
      )
  })
}

function capability<Family extends DepositFamily>(
  routes: Partial<DepositCapabilities>,
  family: Family,
  source: WalletOwnedQuoteAsset,
  reviewedChainId?: string
): DepositCapabilities[Family] {
  const adapter =
    typeof family === 'string' && Object.prototype.hasOwnProperty.call(routes, family)
      ? routes[family]
      : undefined
  const chain = source.chain?.chain
  if (
    !adapter ||
    family !== source.family ||
    (chain?.family !== undefined && chain.family !== family) ||
    (reviewedChainId !== undefined && chain?.id !== reviewedChainId)
  ) {
    throw new Error('This transfer route is unavailable. Get a new quote.')
  }
  return adapter
}

const routes = {
  evm: depositFactories.evm(transferAdapters.evm),
  solana: depositFactories.solana(transferAdapters.solana),
  near: depositFactories.near(transferAdapters.near),
  bitcoin: depositFactories.bitcoin(transferAdapters.bitcoin)
}

export function getQuoteDepositReviewFee<Family extends DepositFamily>(
  prepared: PreparedQuoteDepositTransfer<Family>
) {
  return capability(
    routes,
    prepared.family,
    prepared.source,
    prepared.review.review.chainId
  ).reviewFee(prepared.review)
}

export function createQuoteDepositTransferClient(
  options?: Partial<ReviewedTransferClients>
): QuoteDepositTransferClient {
  const adapters: Partial<DepositCapabilities> = options
    ? {
        evm: options.evm && depositFactories.evm(reviewedTransferFactories.evm(options.evm)),
        solana:
          options.solana &&
          depositFactories.solana(reviewedTransferFactories.solana(options.solana)),
        near: options.near && depositFactories.near(reviewedTransferFactories.near(options.near)),
        bitcoin:
          options.bitcoin &&
          depositFactories.bitcoin(reviewedTransferFactories.bitcoin(options.bitcoin))
      }
    : routes
  return Object.freeze({
    async estimateMaximum(input: MaximumInput) {
      const adapter = capability(adapters, input.source.family, input.source)
      adapter.assertMode?.(input.executionMode)
      const availableRaw = BigInt(input.source.asset.balance.availableRaw)
      if (availableRaw <= 0n) throw new Error('The source wallet has no available balance')
      return adapter.estimateMaximum(input, availableRaw)
    },
    async prepare(input: DepositInput) {
      const { source } = input
      const adapter = capability(adapters, source.family, source)
      adapter.assertMode?.(input.executionMode)
      assertAmountRaw(input.amountRaw)
      if (Boolean(input.nearIntentsBinding) === Boolean(input.rheaSwapBinding)) {
        throw new Error('Quote deposit transfer requires exactly one protocol binding')
      }
      const review = await adapter.buildDeposit(input)
      return Object.freeze({
        family: source.family,
        source,
        review
      }) as PreparedQuoteDepositTransfer
    },
    async approve<Family extends DepositFamily>(prepared: PreparedQuoteDepositTransfer<Family>) {
      const { family, source, review } = prepared
      const value = await capability(
        adapters,
        family,
        source,
        review.review.chainId
      ).sendTransaction(review)
      return Object.freeze({ family, value }) as QuoteDepositTransferSubmission<Family>
    },
    async reject(prepared: PreparedQuoteDepositTransfer) {
      return capability(
        adapters,
        prepared.family,
        prepared.source,
        prepared.review.review.chainId
      ).reject(prepared.review.graph.root.id)
    }
  })
}

export const quoteDepositTransferClient = createQuoteDepositTransferClient()
