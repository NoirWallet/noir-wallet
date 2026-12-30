import type {
  QuoteDepositInput,
  QuoteFundingInput,
  WalletOwnedQuoteAsset
} from '@/core/chains/contracts/quote-deposit'
import type { ExecutionMode as QuoteDepositExecutionMode } from '@/core/accounts/execution-identity'
import type { PortfolioAssetView, PortfolioChainView, PortfolioReadModel } from '@/core/portfolio'
import { privateIdentityPolicy } from '@/core/accounts/execution-identity'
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
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { buildAccountKey } from '@/core/wallet/account-scope'
import { loadTransactions } from '@/lib/indexed-db'
import { getAccountExecutionCapabilities } from '@/core/wallet/execution-capability'
import { getFundingSourceUnavailableReason } from '@/core/wallet/funding-source'
import { signWalletPczt, usesWalletSigning } from '@/services/hardware/wallet-signing'
import type { HardwareSignRequest } from '@/lib/hardware-tab'
import type { HardwareSignSuccessResult } from '@/lib/hardware-sign-result'
import type {
  SendTransactionParams,
  TransactionResult
} from '@/services/chains/zcash/zcash-transaction-types'
import type { Network } from '@/types/wallet'
import {
  getNetworkExecutionCapabilities,
  type AccountNetworksView
} from '@/services/account/account-networks-client'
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
import { getChainAdapter, type AccountTransfer } from '@/services/chains'
import { isQuoteTransferFamily, quoteTransferAdapters } from '@/services/chains/quote-transfers'
import type { EvmMaximumPlan } from '@/services/chains/evm/evm-transfer-capability'
import type { QuoteSubmissionScope } from './quote-payment'
import { assertQuoteDepositAmount } from '@/services/chains/wallet-runtime-client'
import {
  getEvmFeeTierPreviews,
  type NetworkFeePreviews
} from '@/services/send/network-fee-presentation'
import { resolveIntentsEvmAssets } from '@/services/tokens/intents-evm-assets'
import { resolveIntentsEvmChainId } from '@/core/chains/intents-assets'
import { BITCOIN_ADDRESS_POLICY, type BitcoinSupportedAddressType } from '@/core/chains/bitcoin'
import { resolveIntentsWalletAsset } from '@/services/tokens/intents-wallet-assets'
import { RHEA_SWAP_CHAIN_CATALOG } from '@/core/swap/rhea-swap-request'
import {
  estimateTransferMaximum,
  type TransferMaximum,
  type TransferMaximumEstimator,
  type TransferMaximumInput
} from '@/services/send/transfer-maximum'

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
  send: (input: SendTransactionParams) => Promise<TransactionResult | { step: 'sync-required' }>,
  interact?: (
    request: Omit<HardwareSignRequest, 'createdAt' | 'reportToOrigin'>
  ) => Promise<
    | Pick<HardwareSignSuccessResult, 'status' | 'accountKey' | 'txHash' | 'transactionId'>
    | { status: 'interaction-required' | 'cancelled' | 'timeout' }
  >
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
  if (!interact) throw new Error('Swap signing interaction is unavailable')
  const result = await interact(request)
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

type ReviewedAdapters = typeof quoteTransferAdapters
type DepositFamily = keyof ReviewedAdapters
type ReviewedTransferClients = {
  [Family in DepositFamily]: Parameters<ReviewedAdapters[Family]['withClient']>[0]
}

type DepositReview<Family extends DepositFamily> = Awaited<
  ReturnType<ReviewedAdapters[Family]['quote']['buildDeposit']>
>
type DepositResult<Family extends DepositFamily> = Awaited<
  ReturnType<AccountTransfer<Family>['sendTransaction']>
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
      ? await getChainAdapter('evm').transaction.estimateFee(
          {
            assetId: source.asset.asset.id,
            recipient: transaction.to,
            amountRaw: transaction.value
          },
          options
        )
      : await getChainAdapter('evm').transaction.estimateContractCallFee(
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

export type QuoteMaximumInput = QuoteFundingInput & EvmMaximumPlan

export interface QuoteDepositTransferClient {
  readonly estimateMaximum: (input: QuoteMaximumInput) => Promise<TransferMaximum>
  readonly prepare: (input: QuoteDepositInput) => Promise<PreparedQuoteDepositTransfer>
  readonly approve: (
    prepared: PreparedQuoteDepositTransfer,
    scope: QuoteSubmissionScope,
    mode: QuoteDepositExecutionMode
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

function selectedNearCatalogAsset(
  token: SwapToken,
  assetId: string,
  portfolio: PortfolioReadModel
): PortfolioAssetView | null {
  if (!assetId.startsWith('near:') || !Number.isInteger(token.decimals) || token.decimals < 0)
    return null
  try {
    const parsed = parseAssetId(assetId)
    const native = portfolio.assets.find(
      candidate => candidate.asset.chainId === parsed.chainId && candidate.asset.kind === 'native'
    )
    if (!native || parsed.namespace !== 'nep141') return null
    return Object.freeze({
      asset: Object.freeze({
        id: parsed.id,
        chainId: parsed.chainId,
        namespace: parsed.namespace,
        reference: parsed.reference,
        kind: 'token' as const
      }),
      metadata: Object.freeze({
        name: token.name || token.symbol,
        symbol: token.symbol,
        decimals: token.decimals
      }),
      source: 'protocol' as const,
      balance: Object.freeze({
        totalRaw: '0',
        spendableRaw: '0',
        availableRaw: '0',
        pendingRaw: '0',
        mainRaw: '0',
        privateRaw: '0',
        privateOnchainRaw: '0',
        confidentialRaw: '0'
      }),
      chainAccountIds: native.chainAccountIds,
      freshness: 'fresh' as const,
      updatedAt: native.updatedAt
    })
  } catch {
    return null
  }
}

function resolveMappedPortfolioAsset(
  token: SwapToken,
  portfolio: PortfolioReadModel,
  mappings: readonly AssetProtocolSourceMapping[],
  selected = false
): Pick<WalletOwnedQuoteAsset, 'asset' | 'networkFeeAsset' | 'chain' | 'sourceAssetId'> | null {
  const mapping = mappings.find(candidate => candidate.protocolAssetId === token.assetId)
  const protocolAsset = resolveIntentsWalletAsset(token, DEFAULT_NETWORK)
  const assetId = mapping?.assetId ?? protocolAsset?.assetId
  const asset = assetId
    ? (portfolio.assets.find(candidate => candidate.asset.id === assetId) ??
      (selected ? selectedNearCatalogAsset(token, assetId, portfolio) : null))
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
    !isQuoteTransferFamily(chain.chain.family) ||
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

export function resolveSelectedWalletOwnedQuoteAsset(
  token: SwapToken,
  portfolio: PortfolioReadModel,
  receiveTargets: AdditionalReceiveTargetsView | null,
  mappings: readonly AssetProtocolSourceMapping[] = protocolSourceMappings
): WalletOwnedQuoteAsset | null {
  return resolveWalletOwnedQuoteAsset(token, portfolio, receiveTargets, mappings, true)
}

export function resolveWalletOwnedQuoteAsset(
  token: SwapToken,
  portfolio: PortfolioReadModel,
  receiveTargets: AdditionalReceiveTargetsView | null,
  mappings: readonly AssetProtocolSourceMapping[] = protocolSourceMappings,
  selected = false
): WalletOwnedQuoteAsset | null {
  if (!receiveTargetsMatchPortfolio(portfolio, receiveTargets)) {
    return null
  }
  const resolved = resolveMappedPortfolioAsset(token, portfolio, mappings, selected)
  if (!resolved) return null
  const receiveTarget = resolveReceiveTarget(resolved.chain, receiveTargets)
  if (
    !receiveTarget ||
    receiveTarget.kind !== resolved.chain.chain.family ||
    !isQuoteTransferFamily(receiveTarget.kind)
  )
    return null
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

export function selectWalletOwnedQuoteAssetExecution(
  source: WalletOwnedQuoteAsset,
  mode: QuoteDepositExecutionMode,
  privateAddresses?: ReadonlyMap<string, string>,
  publicOnly = false
): WalletOwnedQuoteAsset | null {
  if (!isQuoteTransferFamily(source.family)) return null
  const { chain } = source.chain
  if (chain.family !== undefined && chain.family !== source.family) return null
  const { selectExecution } = depositAdapters[source.family].quote
  if (!selectExecution) return mode === 'main' ? source : null
  return selectExecution(source, mode, privateAddresses?.get(chain.id), publicOnly)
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

type DepositCapabilities = {
  [Family in DepositFamily]: {
    readonly estimateMaximum: TransferMaximumEstimator<
      TransferMaximumInput & Omit<QuoteFundingInput, 'depositAddress'> & EvmMaximumPlan
    >
    readonly quote: {
      readonly assertMode?: (mode: QuoteDepositExecutionMode | undefined) => void
      readonly selectExecution?: (
        source: WalletOwnedQuoteAsset,
        mode: QuoteDepositExecutionMode,
        privateExecutionAddress?: string,
        publicOnly?: boolean
      ) => WalletOwnedQuoteAsset | null
      readonly buildDeposit: (input: QuoteDepositInput) => Promise<DepositReview<Family>>
    }
    readonly reject: ReviewedAdapters[Family]['reject']
    readonly reviewFee: (
      review: DepositReview<Family>
    ) => { amountRaw: string; principalRaw?: string; requiredNativeRaw?: bigint } | undefined
  }
}

type DepositAdapters = {
  readonly [Family in DepositFamily]: DepositCapabilities[Family] & {
    readonly withClient: (client: ReviewedTransferClients[Family]) => DepositCapabilities[Family]
  }
}

const depositAdapters: DepositAdapters = quoteTransferAdapters

function capability<Family extends DepositFamily>(
  family: Family,
  source: WalletOwnedQuoteAsset,
  reviewedChainId?: string,
  clients?: Partial<ReviewedTransferClients>
): DepositCapabilities[Family] {
  const chain = source.chain?.chain
  if (
    !isQuoteTransferFamily(family) ||
    family !== source.family ||
    (chain?.family !== undefined && chain.family !== family) ||
    (reviewedChainId !== undefined && chain?.id !== reviewedChainId)
  ) {
    throw new Error('This transfer route is unavailable. Get a new quote.')
  }
  const adapter = depositAdapters[family]
  if (!clients) return adapter
  const client = clients[family]
  if (!client) throw new Error('This transfer route is unavailable. Get a new quote.')
  return adapter.withClient(client)
}

export function getQuoteDepositReviewFee<Family extends DepositFamily>(
  prepared: PreparedQuoteDepositTransfer<Family>
) {
  return capability(prepared.family, prepared.source, prepared.review.review.chainId).reviewFee(
    prepared.review
  )
}

export function createQuoteDepositTransferClient(
  options?: Partial<ReviewedTransferClients>
): QuoteDepositTransferClient {
  const clients = options && { ...options }
  return Object.freeze({
    async estimateMaximum(input: QuoteMaximumInput) {
      const { depositAddress, ...maximum } = input
      const adapter = capability(input.source.family, input.source, undefined, clients)
      adapter.quote.assertMode?.(input.executionMode)
      return estimateTransferMaximum(
        { ...maximum, recipient: depositAddress },
        adapter.estimateMaximum
      )
    },
    async prepare(input: QuoteDepositInput) {
      const { source } = input
      const { quote } = capability(source.family, source, undefined, clients)
      quote.assertMode?.(input.executionMode)
      assertQuoteDepositAmount(input.amountRaw)
      if (Boolean(input.nearIntentsBinding) === Boolean(input.rheaSwapBinding)) {
        throw new Error('Quote deposit transfer requires exactly one protocol binding')
      }
      const review = await quote.buildDeposit(input)
      return Object.freeze({
        family: source.family,
        source,
        review
      }) as PreparedQuoteDepositTransfer
    },
    async approve<Family extends DepositFamily>(
      prepared: PreparedQuoteDepositTransfer<Family>,
      scope: QuoteSubmissionScope,
      mode: QuoteDepositExecutionMode
    ) {
      const { family, source, review } = prepared
      const chainId = review.review.chainId
      capability(family, source, chainId, clients)
      if (!scope.walletId || !scope.accountId || scope.network !== DEFAULT_NETWORK) {
        throw new Error('This transfer route is unavailable. Get a new quote.')
      }
      const bound = await getChainAdapter({
        family,
        chainId,
        walletId: scope.walletId,
        accountId: scope.accountId,
        mode
      })
      const transaction = bound.transaction ?? bound.intentTransaction
      if (!transaction) throw new Error('This transfer route is unavailable. Get a new quote.')
      const value = await transaction.sendTransaction(review)
      return Object.freeze({ family, value }) as QuoteDepositTransferSubmission<Family>
    },
    async reject(prepared: PreparedQuoteDepositTransfer) {
      return capability(
        prepared.family,
        prepared.source,
        prepared.review.review.chainId,
        clients
      ).reject(prepared.review.graph.root.id)
    }
  })
}

export const quoteDepositTransferClient = createQuoteDepositTransferClient()
