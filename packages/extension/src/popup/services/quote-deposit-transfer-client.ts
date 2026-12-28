import type { PortfolioAssetView, PortfolioChainView, PortfolioReadModel } from '@/core/portfolio'
import { privateIdentityPolicy } from '@/core/accounts/execution-identity'
import {
  addEvmL1FeeWei,
  type EvmFeeEstimate,
  type EvmFeeSelection
} from '@/infrastructure/chains/evm'
import type { NetworkFeeTier, TransactionGraph } from '@/core/transactions/domain'
import {
  parseNearIntentsTransactionBinding,
  parseRheaSwapTransactionBinding,
  type NearIntentsTransactionBinding,
  type RheaSwapTransactionBinding
} from '@/core/transactions/domain'
import type { QuoteResult, SwapToken } from '@/core/services/intents-api'
import type {
  PrivateQuotePurpose,
  RheaSwapQuoteView,
  RheaSwapEvmCallView,
  RheaSwapReviewView,
  RheaSwapToken
} from '@/core/services/rhea-swap'
import {
  getRheaSwapQuoteDeadline,
  isPrivateWithdrawPurpose,
  RHEA_SWAP_CHAIN_CATALOG,
  rheaFeePurpose,
  resolveRheaSwapCanonicalAssetId
} from '@/core/services/rhea-swap'
import {
  getAssetProtocolSourceMappings,
  type AssetProtocolSourceMapping
} from '@/core/prices/asset-market-mappings'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { buildAccountKey } from '@/core/wallet/account-scope'
import { getAccountExecutionCapabilities } from '@/core/wallet/execution-capability'
import { getFundingSourceUnavailableReason } from '@/core/wallet/funding-source'
import { isSidePanelSurface } from '@/lib/extension-display-mode'
import { signWalletPczt, usesWalletSigning } from './wallet-signing'
import {
  openHardwareSignAndWait,
  openHardwareSignTab,
  openMultichainHardwareSignTab
} from '@/lib/hardware-tab'
import type { SendTransactionParams, TransactionResult } from '@/popup/hooks/useTransaction'
import type { Network } from '@/types/wallet'
import {
  getNetworkExecutionCapabilities,
  type AccountNetworksView
} from './account-networks-client'
import { InsufficientBalanceError } from '@/lib/errors'
import { loadTransactions } from '@/lib/indexed-db'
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
} from './receive-targets-client'
import type {
  EvmTransferApprovalResult,
  EvmTransferReview,
  EvmWalletClient
} from './evm-wallet-client'
import { evmWalletClient } from './evm-wallet-client'
import { getEvmFeeTierPreviews, type NetworkFeePreviews } from './network-fee-presentation'
import type {
  BitcoinTransferReview,
  BitcoinTransferApprovalResult,
  BitcoinWalletClient
} from './bitcoin-wallet-client'
import { bitcoinWalletClient } from './bitcoin-wallet-client'
import {
  resolveIntentsEvmAssets,
  resolveIntentsEvmChainId
} from '@/core/services/intents-evm-assets'
import { BITCOIN_ADDRESS_POLICY, type BitcoinSupportedAddressType } from '@/core/chains/bitcoin'
import { resolveIntentsWalletAsset } from '@/core/services/intents-wallet-assets'
import {
  solanaWalletClient,
  type SolanaTransferReview,
  type SolanaTransferSubmission,
  type SolanaWalletClient
} from './solana-wallet-client'
import {
  nearWalletClient,
  type NearTransferReview,
  type NearTransferSubmission,
  type NearWalletClient
} from './near-wallet-client'
import { selectEvmQuoteAssetExecution } from './evm-quote-asset-execution'
import { selectNearQuoteAssetExecution } from './near-quote-asset-execution'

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
    const records = await loadTransactions(expectedAccountKey)
    const recorded =
      records.find(transaction => transaction.txHash === txHash) ??
      records.find(
        transaction =>
          quoteBinding.quoteHandle !== undefined &&
          transaction.quoteBinding?.quoteHandle === quoteBinding.quoteHandle &&
          (transaction.txHash === '' || transaction.txHash === txHash)
      )
    return {
      step: 'success',
      txHash,
      transactionId: recorded?.id,
      accountKey: expectedAccountKey,
      monitored: true
    }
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

export async function openQuoteDepositInteraction(
  submission: QuoteDepositTransferSubmission,
  fromSidePanel = false
) {
  if (
    (submission.family !== 'bitcoin' && submission.family !== 'evm') ||
    submission.value.status !== 'external-signature-required'
  ) {
    throw new Error('Swap signing request is unavailable')
  }
  return openMultichainHardwareSignTab(
    submission.value.transactionId,
    submission.family,
    fromSidePanel
  )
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

export type PreparedQuoteDepositTransfer =
  | Readonly<{
      family: 'evm'
      source: WalletOwnedQuoteAsset
      review: EvmTransferReview
    }>
  | Readonly<{
      family: 'bitcoin'
      source: WalletOwnedQuoteAsset
      review: BitcoinTransferReview
    }>
  | Readonly<{ family: 'solana'; source: WalletOwnedQuoteAsset; review: SolanaTransferReview }>
  | Readonly<{ family: 'near'; source: WalletOwnedQuoteAsset; review: NearTransferReview }>

export type QuoteDepositTransferSubmission =
  | Readonly<{ family: 'evm'; value: EvmTransferApprovalResult }>
  | Readonly<{ family: 'bitcoin'; value: BitcoinTransferApprovalResult }>
  | Readonly<{ family: 'solana'; value: SolanaTransferSubmission }>
  | Readonly<{ family: 'near'; value: NearTransferSubmission }>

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
      ? await evmWalletClient.estimateTransferFee(
          {
            assetId: source.asset.asset.id,
            recipient: transaction.to,
            amountRaw: transaction.value
          },
          options
        )
      : await evmWalletClient.estimateContractCallFee(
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
  /** Prepaid fee used for Max reservation when it differs from the displayed network fee. */
  readonly maximumFeeRaw?: string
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
  const supportedFamily =
    chain?.chain.family === 'evm' ||
    chain?.chain.family === 'bitcoin' ||
    chain?.chain.family === 'solana' ||
    chain?.chain.family === 'near'
  if (!chain || !supportedFamily || chain.chain.capabilities.transaction.status !== 'available') {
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
  if (!receiveTarget) return null
  if (resolved.chain.chain.family === 'evm') {
    if (receiveTarget.kind !== 'evm') return null
    return Object.freeze({
      family: 'evm',
      ...resolved,
      refundAddress: receiveTarget.address
    })
  }
  if (resolved.chain.chain.family === 'bitcoin') {
    if (receiveTarget.kind !== 'bitcoin') return null
    return Object.freeze({
      family: 'bitcoin',
      ...resolved,
      refundAddress: receiveTarget.address,
      bitcoinAddressType: receiveTarget.addressType
    })
  }
  if (resolved.chain.chain.family === 'solana' && receiveTarget.kind === 'solana') {
    return Object.freeze({ family: 'solana', ...resolved, refundAddress: receiveTarget.address })
  }
  if (resolved.chain.chain.family === 'near' && receiveTarget.kind === 'near') {
    return Object.freeze({ family: 'near', ...resolved, refundAddress: receiveTarget.address })
  }
  return null
}

const ZERO_SELECTED_PORTFOLIO_BALANCE = Object.freeze({
  totalRaw: '0',
  spendableRaw: '0',
  availableRaw: '0',
  pendingRaw: '0',
  mainRaw: '0',
  privateRaw: '0',
  privateOnchainRaw: '0',
  confidentialRaw: '0'
})

function selectedNearCatalogAssetId(
  token: SwapToken,
  mappings: readonly AssetProtocolSourceMapping[]
): string | null {
  const mapping = mappings.find(candidate => candidate.protocolAssetId === token.assetId)
  if (mapping) return mapping.assetId
  return resolveIntentsWalletAsset(token, DEFAULT_NETWORK)?.assetId ?? null
}

/** Selected catalog source. A NEAR token omitted from the home portfolio still
 * resolves at zero so Incognito can keep its refund address. */
export function resolveSelectedWalletOwnedQuoteAsset(
  token: SwapToken,
  portfolio: PortfolioReadModel,
  receiveTargets: AdditionalReceiveTargetsView | null,
  mappings: readonly AssetProtocolSourceMapping[] = protocolSourceMappings
): WalletOwnedQuoteAsset | null {
  const owned = resolveWalletOwnedQuoteAsset(token, portfolio, receiveTargets, mappings)
  if (owned) return owned
  if (!receiveTargetsMatchPortfolio(portfolio, receiveTargets)) return null
  const assetId = selectedNearCatalogAssetId(token, mappings)
  if (!assetId || portfolio.assets.some(candidate => candidate.asset.id === assetId)) return null
  let parsed: ReturnType<typeof parseAssetId>
  try {
    parsed = parseAssetId(assetId)
  } catch {
    return null
  }
  const chain = portfolio.chains.find(candidate => candidate.chain.id === parsed.chainId)
  if (
    !chain ||
    chain.chain.family !== 'near' ||
    chain.chain.capabilities.transaction.status !== 'available' ||
    !Number.isInteger(token.decimals) ||
    token.decimals < 0
  ) {
    return null
  }
  const networkFeeAsset = portfolio.assets.find(
    candidate => candidate.asset.chainId === chain.chain.id && candidate.asset.kind === 'native'
  )
  if (!networkFeeAsset) return null
  const receiveTarget = resolveReceiveTarget(chain, receiveTargets)
  if (!receiveTarget || receiveTarget.kind !== 'near') return null
  const asset = Object.freeze({
    asset: Object.freeze({
      id: parsed.id,
      chainId: parsed.chainId,
      namespace: parsed.namespace,
      reference: parsed.reference,
      kind: parsed.namespace === 'slip44' ? ('native' as const) : ('token' as const)
    }),
    metadata: Object.freeze({
      name: token.name || token.symbol,
      symbol: token.symbol,
      decimals: token.decimals
    }),
    source: 'protocol' as const,
    balance: ZERO_SELECTED_PORTFOLIO_BALANCE,
    chainAccountIds: Object.freeze(networkFeeAsset.chainAccountIds ?? []),
    freshness: 'fresh' as const,
    updatedAt: networkFeeAsset.updatedAt ?? 0
  })
  return Object.freeze({
    family: 'near',
    asset,
    networkFeeAsset,
    chain,
    sourceAssetId: token.assetId,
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

export function selectWalletOwnedQuoteAssetExecution(
  source: WalletOwnedQuoteAsset,
  mode: QuoteDepositExecutionMode,
  privateAddresses?: ReadonlyMap<string, string>,
  publicOnly = false
): WalletOwnedQuoteAsset | null {
  const privateExecutionAddress = privateAddresses?.get(source.chain.chain.id)
  switch (source.family) {
    case 'evm':
      return selectEvmQuoteAssetExecution(source, mode, privateExecutionAddress, publicOnly)
    case 'near':
      return selectNearQuoteAssetExecution(source, mode, privateExecutionAddress)
    case 'bitcoin':
    case 'solana':
      return mode === 'main' ? source : null
    default: {
      const unsupported: never = source
      return unsupported
    }
  }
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

function assertQuoteDepositMode(
  source: WalletOwnedQuoteAsset,
  mode: QuoteDepositExecutionMode = 'main'
) {
  if (source.family === 'bitcoin' && !selectWalletOwnedQuoteAssetExecution(source, mode)) {
    throw new Error('Bitcoin quote deposits require a public account')
  }
}

function evmMaximumFeeRaw(estimate: Pick<EvmFeeEstimate, 'maximumFeeWei' | 'l1FeeWei'>): bigint {
  return BigInt(addEvmL1FeeWei(estimate.maximumFeeWei, estimate.l1FeeWei))
}

export function createQuoteDepositTransferClient(options: {
  readonly evm: Pick<
    EvmWalletClient,
    | 'estimateTransferFee'
    | 'estimateContractCallFee'
    | 'prepareTransfer'
    | 'prepareContractCall'
    | 'approveTransfer'
    | 'rejectTransfer'
  >
  readonly bitcoin: Pick<
    BitcoinWalletClient,
    'prepareTransfer' | 'approveTransfer' | 'rejectTransfer'
  >
  readonly solana: Pick<
    SolanaWalletClient,
    'prepareTransfer' | 'approveTransfer' | 'rejectTransfer'
  >
  readonly near: Pick<NearWalletClient, 'prepareTransfer' | 'approveTransfer' | 'rejectTransfer'>
}): QuoteDepositTransferClient {
  const client: QuoteDepositTransferClient = {
    estimateMaximum: async input => {
      assertQuoteDepositMode(input.source, input.executionMode)
      const availableRaw = BigInt(input.source.asset.balance.availableRaw)
      if (availableRaw <= 0n) throw new Error('The source wallet has no available balance')

      if (input.source.family === 'evm') {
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
          input.quotedAmountRaw === undefined
            ? null
            : BigInt(assertAmountRaw(input.quotedAmountRaw))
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
            ? await options.evm.estimateContractCallFee(
                {
                  chainId: input.source.chain.chain.id,
                  contractAddress: transaction.to,
                  valueRaw: transaction.value,
                  calldata: transaction.data
                },
                prepareOptions
              )
            : await options.evm.estimateTransferFee(
                {
                  assetId: input.source.asset.asset.id,
                  recipient: transaction?.to ?? input.depositAddress,
                  amountRaw: transaction?.value ?? probeAmountRaw
                },
                prepareOptions
              )
        let payableNativeMaximumRaw: bigint | null = null
        if (isNative && !transaction && estimate.amountIndependent !== true) {
          const initialFee = evmMaximumFeeRaw(estimate)
          let candidate = availableRaw - initialFee - (initialFee + 3n) / 4n
          // Recheck the proposed value: Arbitrum gas can depend on transfer amount.
          // A payable candidate need not equal a moving fee quote's theoretical maximum.
          for (let attempt = 0; attempt < 6; attempt += 1) {
            if (candidate <= 0n) break
            const checked = await options.evm.estimateTransferFee(
              {
                assetId: input.source.asset.asset.id,
                recipient: input.depositAddress,
                amountRaw: candidate.toString()
              },
              prepareOptions
            )
            const fee = evmMaximumFeeRaw(checked)
            const affordable = availableRaw - fee - (fee + 3n) / 4n
            if (affordable <= 0n) break
            if (candidate <= affordable) {
              estimate = checked
              payableNativeMaximumRaw = candidate
              break
            }
            // Small quote drift should not force an exact fixed point on every block.
            // Leave a little room for the next check, but preserve the exact candidate
            // when gas changes materially with the transfer value.
            const shortfall = candidate - affordable
            const driftReserve = (fee + 99n) / 100n
            candidate =
              shortfall <= driftReserve && affordable > driftReserve
                ? affordable - driftReserve
                : affordable
          }
          if (payableNativeMaximumRaw === null) {
            throw new Error('Unable to calculate a spendable EVM maximum')
          }
        }
        const feeRaw = evmMaximumFeeRaw(estimate)
        // Max needs room for a fresh RHEA quote and EVM fee calculation before signing.
        const feeHeadroomRaw = (feeRaw + 3n) / 4n
        const computedNativeMaximumRaw = availableRaw - feeRaw - feeHeadroomRaw - additionalValueRaw
        const amountRaw = isNative
          ? payableNativeMaximumRaw !== null && payableNativeMaximumRaw < computedNativeMaximumRaw
            ? payableNativeMaximumRaw
            : computedNativeMaximumRaw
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

      if (input.source.family === 'solana' || input.source.family === 'near') {
        const isNative = input.source.asset.asset.kind === 'native'
        const probeAmountRaw = isNative ? '1' : availableRaw.toString()
        const wallet = input.source.family === 'solana' ? options.solana : options.near
        const review = await wallet.prepareTransfer({
          assetId: input.source.asset.asset.id,
          recipient: input.depositAddress,
          amountRaw: probeAmountRaw
        })
        try {
          const prepaidFeeRaw =
            'debit' in review
              ? review.debit.maximumFeeRaw
              : review.graph.root.intent?.feeLimit?.amountRaw
          if (prepaidFeeRaw === undefined || !/^(0|[1-9][0-9]*)$/.test(prepaidFeeRaw))
            throw new Error('The maximum estimate has no valid network fee')
          const displayedFeeRaw = review.graph.root.intent?.networkFee?.amountRaw ?? prepaidFeeRaw
          if (!/^(0|[1-9][0-9]*)$/.test(displayedFeeRaw))
            throw new Error('The maximum estimate has no valid network fee')
          const feeRaw = BigInt(prepaidFeeRaw)
          const summary = review.review.summary
          const reserveRaw = 'debit' in review ? BigInt(review.debit.storageReserveRaw) : 0n
          const actionDepositRaw =
            summary.schema === 'near.transaction.v1'
              ? summary.fields.actions.reduce(
                  (total, action) =>
                    total + (action.kind === 'function-call' ? BigInt(action.depositYocto) : 0n),
                  0n
                )
              : 0n
          const attachedDepositRaw =
            actionDepositRaw > BigInt(probeAmountRaw)
              ? actionDepositRaw - BigInt(probeAmountRaw)
              : 0n
          const amountRaw = isNative
            ? availableRaw - feeRaw - reserveRaw - attachedDepositRaw
            : availableRaw
          if (amountRaw <= 0n) {
            throw new InsufficientBalanceError(input.source.networkFeeAsset.metadata.symbol)
          }
          return Object.freeze({
            amountRaw: amountRaw.toString(),
            networkFeeRaw: displayedFeeRaw,
            maximumFeeRaw: prepaidFeeRaw,
            networkFeeSymbol: input.source.networkFeeAsset.metadata.symbol,
            networkFeeDecimals: input.source.networkFeeAsset.metadata.decimals
          })
        } finally {
          await wallet.rejectTransfer(review.graph.root.id)
        }
      }

      const review = await options.bitcoin.prepareTransfer(
        {
          recipient: input.depositAddress,
          amount: Object.freeze({ mode: 'max' as const })
        },
        {
          bitcoinAddressType: input.source.bitcoinAddressType,
          ...(input.feeTier === undefined ? {} : { feeTier: input.feeTier })
        }
      )
      try {
        const summary = review.review.summary
        const amountRaw = review.graph.root.intent?.primaryAmount?.amountRaw
        if (
          summary.schema !== 'bitcoin.psbt.v1' ||
          amountRaw === undefined ||
          BigInt(amountRaw) <= 0n
        ) {
          throw new Error('The Bitcoin maximum estimate has an invalid signing summary')
        }
        return Object.freeze({
          amountRaw,
          networkFeeRaw: summary.fields.feeSats,
          networkFeeSymbol: input.source.networkFeeAsset.metadata.symbol,
          networkFeeDecimals: input.source.networkFeeAsset.metadata.decimals
        })
      } finally {
        await options.bitcoin.rejectTransfer(review.graph.root.id)
      }
    },
    prepare: async input => {
      assertQuoteDepositMode(input.source, input.executionMode)
      const amountRaw = assertAmountRaw(input.amountRaw)
      const bindingCount = [input.nearIntentsBinding, input.rheaSwapBinding].filter(Boolean).length
      if (bindingCount !== 1) {
        throw new Error('Quote deposit transfer requires exactly one protocol binding')
      }
      if (input.rheaSwapBinding && input.source.family !== 'bitcoin') {
        throw new Error('This transfer route is unavailable. Get a new quote.')
      }
      const nearIntentsBinding = input.nearIntentsBinding
      if (input.source.family === 'evm') {
        if (!nearIntentsBinding) throw new Error('NEAR Intents transaction binding is missing')
        const review = await options.evm.prepareTransfer(
          {
            assetId: input.source.asset.asset.id,
            recipient: input.depositAddress,
            amountRaw
          },
          {
            nearIntentsBinding,
            ...(input.feeTier === undefined ? {} : { feeTier: input.feeTier }),
            ...(input.executionMode === undefined ? {} : { executionMode: input.executionMode })
          }
        )
        return Object.freeze({ family: 'evm' as const, source: input.source, review })
      }
      if (input.source.family === 'solana') {
        if (!nearIntentsBinding) throw new Error('NEAR Intents transaction binding is missing')
        const review = await options.solana.prepareTransfer(
          {
            assetId: input.source.asset.asset.id,
            recipient: input.depositAddress,
            amountRaw
          },
          { nearIntentsBinding }
        )
        return Object.freeze({ family: 'solana' as const, source: input.source, review })
      }
      if (input.source.family === 'near') {
        if (!nearIntentsBinding) {
          throw new Error('NEAR transfer protocol binding is missing')
        }
        const review = await options.near.prepareTransfer(
          {
            assetId: input.source.asset.asset.id,
            recipient: input.depositAddress,
            amountRaw
          },
          {
            nearIntentsBinding,
            ...(input.stationPaysGas === true ? { stationPaysGas: true } : {})
          }
        )
        return Object.freeze({ family: 'near' as const, source: input.source, review })
      }
      const review = await options.bitcoin.prepareTransfer(
        {
          recipient: input.depositAddress,
          amount: Object.freeze({ mode: 'exact' as const, valueSats: amountRaw })
        },
        {
          nearIntentsBinding: input.nearIntentsBinding,
          rheaSwapBinding: input.rheaSwapBinding,
          bitcoinAddressType: input.source.bitcoinAddressType,
          ...(input.feeTier === undefined ? {} : { feeTier: input.feeTier })
        }
      )
      return Object.freeze({ family: 'bitcoin' as const, source: input.source, review })
    },
    approve: async prepared => {
      const transactionId = prepared.review.graph.root.id
      const fingerprint = prepared.review.review.payloadFingerprint.digestHex
      if (prepared.family === 'evm') {
        const value = await options.evm.approveTransfer(transactionId, fingerprint)
        return Object.freeze({ family: 'evm' as const, value })
      }
      if (prepared.family === 'solana') {
        const value = await options.solana.approveTransfer(transactionId, fingerprint)
        return Object.freeze({ family: 'solana' as const, value })
      }
      if (prepared.family === 'near') {
        const value = await options.near.approveTransfer(transactionId, fingerprint)
        return Object.freeze({ family: 'near' as const, value })
      }
      const value = await options.bitcoin.approveTransfer(transactionId, fingerprint)
      return Object.freeze({ family: 'bitcoin' as const, value })
    },
    reject: prepared => {
      const transactionId = prepared.review.graph.root.id
      if (prepared.family === 'evm') return options.evm.rejectTransfer(transactionId)
      if (prepared.family === 'bitcoin') return options.bitcoin.rejectTransfer(transactionId)
      if (prepared.family === 'solana') return options.solana.rejectTransfer(transactionId)
      return options.near.rejectTransfer(transactionId)
    }
  }
  return Object.freeze(client)
}

export const quoteDepositTransferClient = createQuoteDepositTransferClient({
  evm: evmWalletClient,
  bitcoin: bitcoinWalletClient,
  solana: solanaWalletClient,
  near: nearWalletClient
})
