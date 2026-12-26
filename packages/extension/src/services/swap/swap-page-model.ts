import type { ChainFeatureFlagValue } from '@/config/multichain-feature-flags'
import type { PortfolioReadModel } from '@/core/portfolio'
import type { SavedSwapTokenSelection } from '@/store/swap-store'
import { ZEC_ZCASH_ASSET } from '@/config/intents'
import { decodeFunctionData, parseAbi } from 'viem'
import {
  isFundingSource,
  isZcashPaymentAddress,
  normalizeZcashTransparentRecipient
} from '@/core/zcash/address'
import { isZecToken, type SwapToken } from '@/services/swap/intents/intents-api'
import type { IntentsManagedAsset } from '@/services/tokens/intents-managed-assets'
import { getEvmNetworkConfigs } from '@/config/networks'
import { resolveIntentsEvmAssets } from '@/services/tokens/intents-evm-assets'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { getSwapChainCatalog, isSwapNetworkEnabled } from './swap-catalog-loading'
import { sortTokenSelectorNetworks } from '@/services/tokens/token-selector-chain-order'
import type { getIncognito } from '@/services/account/account-networks-client'
import {
  RHEA_SWAP_CHAIN_CATALOG,
  type RheaSwapQuoteRequest,
  type RheaSwapReviewView,
  type RheaSwapToken
} from '@/services/swap/rhea'
import { createInitialProductChainRegistry } from '@/core/chains/registry'
import { getInitialProductChainDefinitions } from '@/core/chains/registry/product-chain-definitions'
import {
  resolveNearSwapSettlement,
  type NearSwapSettlement
} from '@/core/chains/near/near-swap-settlement'
import { safeBig } from '@/lib/big'
import { getFundingAmountError } from '@/core/wallet/funding-balance'
import {
  formatBaseUnitAmount,
  formatBaseUnitDecimalAmount,
  parseDisplayUnitAmount
} from '@/lib/number-format'
import { formatNearBalanceShortage } from '@/infrastructure/chains/near/near-rpc-client'

import {
  resolvePrivateQuoteAddress,
  resolveWalletOwnedQuoteAsset,
  resolveRheaSwapDestinationIdentity,
  resolveWalletQuoteReceiveTarget,
  type PreparedQuoteDepositTransfer,
  type QuoteDepositExecutionMode,
  type WalletOwnedQuoteAsset
} from '@/services/swap/quote-deposit-transfer-client'
import type { AdditionalReceiveTargetsView } from '@/services/account/receive-targets-client'
import type { AccountAddresses, FundingSource, Network } from '@/types'
import {
  parseShieldSwapZecSourceParam,
  shieldSwapZecSourceParam,
  type ShieldSwapZecSourceKind
} from '@/services/confidential/shield-swap-zec-sources'
import type { ShieldFundingAsset } from '@/services/confidential/shield-transfer'
import { resolveAccountAvailableRaw } from '@/services/send/transfer-availability'
import { readNearSwapBalanceRaw } from '@/services/swap/near-quote-asset-execution'
import {
  nearDirectCatalogToken,
  nearDirectQuoteAsset
} from '@/core/chains/near/near-incognito-move'
import {
  filterCrossChainSendDestinations,
  getCrossChainSendWalletAssetId,
  type CrossChainSendCapabilities
} from '@/services/send/cross-chain-send-assets'

const ERC20_TRANSFER_ABI = parseAbi([
  'function transfer(address to, uint256 amount) returns (bool)'
])

export function resolveSwapResultReturnPaths(input: {
  sourceAssetId?: string | null
  originPath: string | null
  crossChainScopeMatches: boolean
  crossChainSend: boolean
  publicPrivacySend: boolean
  privateBalanceTransfer: boolean
  privateTransfer: boolean
  privateFundingRequestId: string | null
  walletId: string | null
  accountId: string | null
  sourceMode: QuoteDepositExecutionMode
  shieldSelected: boolean
  shieldSource: ShieldSwapZecSourceKind | null
}): { crossChainOriginPath: string | null; resultReturnPath: string } {
  const { sourceAssetId, originPath } = input
  const crossChainOriginPath =
    input.crossChainScopeMatches &&
    originPath?.startsWith('/') &&
    !originPath.startsWith('//') &&
    !originPath.includes('\\') &&
    !originPath.startsWith('/send') &&
    !originPath.startsWith('/transaction-result')
      ? originPath
      : null
  const sendPath = (sourceMode: 'main' | 'private') =>
    sourceAssetId ? `/send?${new URLSearchParams({ assetId: sourceAssetId, sourceMode })}` : '/send'

  let resultReturnPath: string
  if (input.privateFundingRequestId) {
    resultReturnPath = `/approval?requestId=${encodeURIComponent(input.privateFundingRequestId)}`
  } else if (input.crossChainSend || input.publicPrivacySend) {
    resultReturnPath = crossChainOriginPath ?? '/'
  } else if (input.privateBalanceTransfer) {
    const from = input.privateTransfer ? 'private' : 'public'
    const to = input.privateTransfer ? 'public' : 'private'
    resultReturnPath = `/transfer?${new URLSearchParams({
      ...(sourceAssetId ? { assetId: sourceAssetId } : {}),
      from,
      to,
      intent: input.privateTransfer ? 'withdraw' : 'deposit',
      mode: 'private'
    })}`
  } else if (input.privateTransfer) {
    resultReturnPath = sendPath('private')
  } else {
    const params = new URLSearchParams({
      balanceDomain: input.shieldSelected
        ? 'shield'
        : input.sourceMode === 'private'
          ? 'private'
          : 'public',
      ...(input.walletId && input.accountId
        ? { sourceWalletId: input.walletId, sourceAccountId: input.accountId }
        : {}),
      ...(input.shieldSelected && input.shieldSource
        ? { shieldZecSource: shieldSwapZecSourceParam(input.shieldSource) }
        : {})
    })
    resultReturnPath = `/swap?${params}`
  }
  return { crossChainOriginPath, resultReturnPath }
}

export function resolveSwapPrivateNetworks(
  networks: ReturnType<typeof getIncognito>['transactionNetworks'],
  enabledFlags: readonly ChainFeatureFlagValue[]
): ReadonlyMap<string, string> {
  const eligible = networks.filter(({ chain }) => isSwapNetworkEnabled(chain, enabledFlags))
  const ordered = sortTokenSelectorNetworks(eligible, ({ chain }) => ({
    id: chain.id,
    name: chain.displayName
  }))
  return new Map(
    ordered.map(({ chain, privateExecutionAddress }) => [chain.id, privateExecutionAddress])
  )
}

export function resolveSwapRecipientChainId(
  token: RheaSwapToken | null,
  network: Network
): string | null {
  if (!token) return null
  const descriptor = getSwapChainCatalog(network).find(
    chain => chain.apiChainId === token.rheaChainId
  )
  if (!descriptor) return null
  if (/^\d+$/.test(descriptor.apiChainId)) return `eip155:${descriptor.apiChainId}`
  return (
    createInitialProductChainRegistry(network)
      .list()
      .find(chain => chain.family === descriptor.walletFamily)?.id ?? null
  )
}

export function isOrdinarySwapDestinationEnabled(
  token: RheaSwapToken,
  enabledChains: readonly { readonly id: string }[] | undefined,
  network: Network
): boolean {
  if (!enabledChains) return false
  const chainId = resolveSwapRecipientChainId(token, network)
  return Boolean(chainId && enabledChains.some(chain => chain.id === chainId))
}

/** Ordinary Swap source rows hide catalog ZEC when Shield/Legacy extra rows already represent it. */
export function isOrdinarySwapSourceCatalogToken(
  token: SwapToken,
  input: {
    readonly zecSourceRowCount: number
    readonly hasManagedZcashDestination: boolean
  }
): boolean {
  return !isZecToken(token) || (input.zecSourceRowCount === 0 && input.hasManagedZcashDestination)
}

export function resolveOrdinarySwapRecipientNotice(input: {
  readonly tokenOut: RheaSwapToken | null
  readonly recipientAddress: string
  readonly destinationLoading: boolean
  readonly selectionReady: boolean
  readonly network: Network
  readonly receiveTargetsReady?: boolean
}): 'cannotReceive' | 'networkUnavailable' | null {
  if (
    !input.tokenOut ||
    input.recipientAddress ||
    input.destinationLoading ||
    !input.selectionReady ||
    input.receiveTargetsReady === false
  ) {
    return null
  }
  const chainId = resolveSwapRecipientChainId(input.tokenOut, input.network)
  const supported = Boolean(
    chainId && getInitialProductChainDefinitions(input.network).some(chain => chain.id === chainId)
  )
  return supported ? 'cannotReceive' : 'networkUnavailable'
}

export function canEnableOrdinarySwapReceiveNetwork(input: {
  readonly tokenOut: RheaSwapToken | null
  readonly enabledChains: readonly { readonly id: string }[] | undefined
  readonly bonsai: boolean
  readonly walletId: string | null
  readonly accountId: string | null
  readonly network: Network
}): boolean {
  const chainId = resolveSwapRecipientChainId(input.tokenOut, input.network)
  return Boolean(
    input.tokenOut &&
    chainId &&
    getInitialProductChainDefinitions(input.network).some(chain => chain.id === chainId) &&
    input.bonsai &&
    input.walletId &&
    input.accountId &&
    !input.enabledChains?.some(chain => chain.id === chainId)
  )
}

export function resolveNativeZecIntentsDestination(
  token: RheaSwapToken,
  portfolio: PortfolioReadModel | null,
  network: Network,
  managedAssets: readonly IntentsManagedAsset[],
  protocolTokens: readonly SwapToken[],
  destinations: readonly ShieldFundingAsset[] = []
): Readonly<{ chainId: string; assetId: string; protocolAssetId: string }> | null {
  const internal = destinations.find(
    asset =>
      asset.asset.metadata.decimals === token.decimals &&
      (asset.asset.asset.id === token.assetId || asset.managed.protocolAssetId === token.assetId)
  )
  if (internal)
    return Object.freeze({
      chainId: internal.managed.chainId,
      assetId: internal.managed.assetId,
      protocolAssetId: internal.managed.protocolAssetId
    })
  if (isZecToken(token)) return null
  const chainId = resolveSwapRecipientChainId(token, network)
  if (!chainId) return null
  const managed = managedAssets.find(
    asset =>
      asset.chainId === chainId &&
      asset.decimals === token.decimals &&
      (asset.assetId === token.assetId ||
        asset.protocolAssetId === token.assetId ||
        (asset.namespace === 'erc20' &&
          token.contractAddress !== null &&
          token.contractAddress !== undefined &&
          asset.reference.toLowerCase() === token.contractAddress.toLowerCase()))
  )
  const native = token.isNative ? resolveRheaSwapDestinationIdentity(token, portfolio) : null
  const assetId = managed?.assetId ?? native?.assetId
  const protocolAssetId =
    managed?.protocolAssetId ??
    (native && protocolTokens.some(candidate => candidate.assetId === token.assetId)
      ? token.assetId
      : null)
  if (!assetId || !protocolAssetId || (managed?.chainId ?? native?.chainId) !== chainId) return null
  return Object.freeze({ chainId, assetId, protocolAssetId })
}

// Adapt internal assets to the shared form model without loading a Public swap catalog.
export function confidentialDestinationFormToken(
  asset: ShieldFundingAsset,
  token: SwapToken
): RheaSwapToken | null {
  const descriptor = RHEA_SWAP_CHAIN_CATALOG.find(chain => chain.blockchain === token.blockchain)
  if (!descriptor || asset.managed.protocolAssetId !== token.assetId) return null
  return Object.freeze({
    ...token,
    symbol: asset.asset.metadata.symbol,
    assetId: asset.asset.asset.id,
    rheaChainId: descriptor.apiChainId,
    tokenListChainId: descriptor.tokenListChainId,
    rheaAddress:
      asset.asset.asset.kind === 'native' && asset.chain.chain.family === 'evm'
        ? '0x0000000000000000000000000000000000000000'
        : asset.asset.asset.reference,
    isNative: asset.asset.asset.kind === 'native',
    sources: Object.freeze(['near-intents'])
  })
}

export function resolveManagedSwapRecipient(input: {
  readonly address: string
  readonly zcashAddresses?: AccountAddresses
  readonly walletAddress?: string
  readonly privateAddress?: string
  readonly isEvm: boolean
}): FundingSource | 'main' | 'private' | null {
  if (!input.address) return null
  if (input.zcashAddresses) {
    const type = Object.entries(input.zcashAddresses).find(
      ([, address]) => address === input.address
    )?.[0]
    return isFundingSource(type) ? type : null
  }
  const matches = (candidate: string | undefined) =>
    candidate &&
    (input.isEvm
      ? candidate.toLowerCase() === input.address.toLowerCase()
      : candidate === input.address)
  if (matches(input.walletAddress)) return 'main'
  if (matches(input.privateAddress)) return 'private'
  return null
}

export function resolveSwapRefreshChainId(
  token: RheaSwapToken | null,
  receiveTargets: AdditionalReceiveTargetsView | null
): string | undefined {
  if (!token || isZecToken(token)) return undefined
  return receiveTargets?.targets.find(target =>
    target.kind === 'evm'
      ? target.chain.id === `eip155:${token.rheaChainId}`
      : target.kind === token.rheaChainId ||
        (target.kind === 'bitcoin' && token.rheaChainId === 'btc')
  )?.chain.id
}

export {
  getRheaSwapQuoteDeadline,
  isRheaSwapQuoteFresh
} from '@/services/swap/rhea/rhea-swap-quote-validity'

export function resolveShieldDomainZecFundingSource(input: {
  readonly isZecSource: boolean
  readonly selectedFundingSource: FundingSource
  readonly publicPrivacySendRequested?: boolean
  readonly publicPrivacyFundingSource?: FundingSource
  readonly privateSwapRequested?: boolean
}): FundingSource {
  if (!input.isZecSource) return input.selectedFundingSource
  if (input.publicPrivacySendRequested)
    return input.publicPrivacyFundingSource ?? input.selectedFundingSource
  if (input.privateSwapRequested) return 'shielded'
  return input.selectedFundingSource
}

type SwapDomain = 'public' | 'private' | 'shield'
type SwapTokenRef = Pick<SwapToken, 'assetId' | 'symbol'>
export type SwapSelection =
  | { kind: 'wallet'; fundingSource: FundingSource; address?: string }
  | { kind: 'native-zec'; fundingSource: FundingSource; address?: string }
  | { kind: 'confidential'; destination: FundingSource | null }

export interface SwapSession {
  domain: SwapDomain | null
  selection: SwapSelection | null
  pair: SavedSwapTokenSelection | null
  amount: string
  revision: number
}

export function resolveSwapEntry(path: string, params: URLSearchParams): SwapSession | null {
  const shield = path === '/shield-swap' || params.get('balanceDomain') === 'shield'
  const provider = params.get('provider')
  const destination = params.get('nativeZecDestination')
  const funding = params.get('fundingSource')
  let selection: SwapSelection | null = null
  if (shield) {
    if (provider && provider !== 'zcash-shield' && provider !== 'near-confidential') return null
    const legacySource =
      params.get('balanceDomain') === 'shield' && isFundingSource(funding) ? funding : null
    const source =
      parseShieldSwapZecSourceParam(params.get('shieldZecSource')) ??
      legacySource ??
      (provider === 'zcash-shield' ? 'shielded' : null)
    if (source && source !== 'intents') {
      if (provider === 'near-confidential' || destination) return null
      selection = { kind: 'native-zec', fundingSource: source }
    } else if (source || provider || destination || params.has('source') || params.has('assetId')) {
      if (provider === 'zcash-shield' || (destination && !isFundingSource(destination))) return null
      selection = {
        kind: 'confidential',
        destination: isFundingSource(destination) ? destination : null
      }
    }
  } else if (isFundingSource(funding)) {
    selection = { kind: 'wallet', fundingSource: funding }
  }
  return { domain: shield ? 'shield' : null, selection, pair: null, amount: '', revision: 0 }
}

export type SwapSessionAction =
  | { type: 'amount'; value: string }
  | { type: 'domain'; domain: SwapDomain }
  | {
      type: 'restore'
      domain: 'public' | 'private'
      from: SwapTokenRef
      to: SwapTokenRef
      amount: string
    }
  | { type: 'funding'; selection: SwapSelection }
  | {
      type: 'pair'
      from: SwapTokenRef | null
      to: SwapTokenRef | null
      selection?: SwapSelection
      keepAmount?: boolean
    }
  | { type: 'reverse'; from: SwapTokenRef; to: SwapTokenRef; selection: SwapSelection }

export function swapSessionReducer(state: SwapSession, action: SwapSessionAction): SwapSession {
  if (action.type === 'amount')
    return state.amount === action.value ? state : { ...state, amount: action.value }
  const next = { ...state, revision: state.revision + 1, amount: '' }
  if (action.type === 'domain')
    return {
      ...next,
      domain: action.domain,
      // Scope reset leaves domain unset; initializing it must keep a selection chosen in that gap.
      selection: state.domain && state.domain !== action.domain ? null : state.selection
    }
  if (action.type === 'funding') return { ...next, selection: action.selection }
  const reverse = action.type === 'reverse'
  const from = reverse ? action.to : action.from
  const to = reverse ? action.from : action.to
  const restoring = action.type === 'restore'
  const selection = restoring ? null : (action.selection ?? state.selection)
  return {
    ...next,
    selection,
    domain: restoring ? action.domain : state.domain,
    amount: restoring ? action.amount : !reverse && action.keepAmount ? state.amount : '',
    pair: {
      tokenInId: from?.assetId ?? null,
      tokenInSymbol: from?.symbol,
      tokenOutId:
        selection?.kind === 'confidential' && selection.destination
          ? ZEC_ZCASH_ASSET
          : (to?.assetId ?? null),
      tokenOutSymbol: to?.symbol
    }
  }
}

export function resolveReviewedZcashDepositAmount(input: {
  readonly reviewing: boolean
  readonly quoteHandle: string | undefined
  readonly review: RheaSwapReviewView | null
  readonly depositAddress: string
}): string | null {
  const { reviewing, quoteHandle, review, depositAddress } = input
  if (
    !reviewing ||
    !review ||
    review.quoteHandle !== quoteHandle ||
    review.execution.kind !== 'zcash-transfer' ||
    review.execution.target !== depositAddress ||
    review.execution.amountRaw !== review.amountIn
  )
    return null
  return formatBaseUnitDecimalAmount(review.amountIn, 8)
}

export function resolveSwapReviewAction(input: {
  readonly isZecSource: boolean
  readonly hasDepositAddress: boolean
  readonly hasSigningReview: boolean
  readonly hasPreparedTransfer: boolean
  readonly stationEstimateReady?: boolean
}): 'zcash-transfer' | 'wallet-signing' | 'wallet-transfer' | 'unavailable' {
  if (input.hasSigningReview) return 'wallet-signing'
  if (input.isZecSource) return input.hasDepositAddress ? 'zcash-transfer' : 'unavailable'
  if (input.hasPreparedTransfer || input.stationEstimateReady) return 'wallet-transfer'
  return 'unavailable'
}

export function resolveSwapSourceExecutionTarget(input: {
  readonly review: RheaSwapReviewView
  readonly prepared: PreparedQuoteDepositTransfer | null
  readonly tokenIn: SwapToken
  readonly approvalPending: boolean
}): { readonly label: 'Deposit address' | 'Contract'; readonly address: string } | null {
  const { review, prepared, tokenIn, approvalPending } = input
  if (!prepared || approvalPending || !review.execution.target) return null
  if (prepared.family === 'bitcoin' && review.execution.kind === 'bitcoin-transfer') {
    return { label: 'Deposit address', address: review.execution.target }
  }
  if (prepared.family !== 'evm' || review.execution.kind !== 'evm-transaction') return null
  const summary = prepared.review.review.summary
  if (summary.schema !== 'evm.transaction.v1') return null
  const target = summary.fields.to
  if (!target || target.toLowerCase() !== review.execution.target.toLowerCase()) return null
  if (summary.fields.calldata.byteLength === 0 && summary.fields.valueWei === review.amountIn) {
    return { label: 'Deposit address', address: target }
  }
  if (tokenIn.contractAddress?.toLowerCase() === target.toLowerCase()) {
    const calldata = summary.fields.calldata
    if (
      summary.fields.valueWei === '0' &&
      calldata.encoding === 'hex' &&
      calldata.byteLength === 68 &&
      /^0xa9059cbb[0-9a-fA-F]{128}$/.test(calldata.value)
    ) {
      try {
        const transfer = decodeFunctionData({
          abi: ERC20_TRANSFER_ABI,
          data: calldata.value as `0x${string}`
        })
        if (transfer.args[1].toString() === review.amountIn) {
          return { label: 'Deposit address', address: transfer.args[0] }
        }
      } catch {
        // Keep the verified contract target when calldata cannot be decoded.
      }
    }
    return { label: 'Contract', address: target }
  }
  return null
}

export function resolveSwapStatusPollingProvider(input: {
  readonly depositAddress?: string
  readonly rheaQuoteHandle?: string
}): 'near-intents' | 'rhea-swap' | null {
  if (input.rheaQuoteHandle) return 'rhea-swap'
  return input.depositAddress ? 'near-intents' : null
}

export function getNearBatchNetworkFee(
  networkFeeYocto: string,
  feeAsset: { readonly decimals: number; readonly symbol: string }
): { readonly amount: string; readonly symbol: string } {
  return Object.freeze({
    amount: formatBaseUnitAmount(networkFeeYocto, feeAsset.decimals),
    symbol: feeAsset.symbol
  })
}

export function getPreparedSwapNetworkFee(
  prepared: PreparedQuoteDepositTransfer | null
): { readonly amount: string; readonly symbol: string } | null {
  if (!prepared) return null
  const summary = prepared.review.review.summary
  if (prepared.family === 'evm' && summary.schema === 'evm.transaction.v1') {
    return Object.freeze({
      amount: formatBaseUnitAmount(
        summary.fields.maximumFeeWei,
        prepared.source.networkFeeAsset.metadata.decimals
      ),
      symbol: prepared.source.networkFeeAsset.metadata.symbol
    })
  }
  if (prepared.family === 'bitcoin' && summary.schema === 'bitcoin.psbt.v1') {
    return Object.freeze({
      amount: formatBaseUnitAmount(
        summary.fields.feeSats,
        prepared.source.networkFeeAsset.metadata.decimals
      ),
      symbol: prepared.source.networkFeeAsset.metadata.symbol
    })
  }
  if (prepared.family === 'solana' || prepared.family === 'near') {
    const intent = prepared.review.graph.root.intent
    const amountRaw =
      prepared.family === 'near'
        ? (intent?.networkFee?.amountRaw ?? intent?.feeLimit?.amountRaw)
        : intent?.feeLimit?.amountRaw
    if (amountRaw === undefined) return null
    return Object.freeze({
      amount: formatBaseUnitAmount(amountRaw, prepared.source.networkFeeAsset.metadata.decimals),
      symbol: prepared.source.networkFeeAsset.metadata.symbol
    })
  }
  return null
}

export function isPreparedSwapFeeUnaffordable(
  prepared: PreparedQuoteDepositTransfer | null
): boolean {
  if (prepared?.family !== 'evm') return false
  const summary = prepared.review.review.summary
  if (summary.schema !== 'evm.transaction.v1') return false
  const requiredRaw = BigInt(summary.fields.valueWei) + BigInt(summary.fields.maximumFeeWei)
  return requiredRaw > BigInt(prepared.source.networkFeeAsset.balance.availableRaw)
}

function formatSwapTokenPortfolioBalance(
  token: RheaSwapToken,
  portfolio: PortfolioReadModel,
  receiveTargets: AdditionalReceiveTargetsView | null,
  executionMode: QuoteDepositExecutionMode
): string | undefined {
  const owned = receiveTargets && resolveWalletOwnedQuoteAsset(token, portfolio, receiveTargets)
  if (owned) {
    const availableRaw = resolveWalletSwapSourceAvailableRaw(owned, executionMode)
    if (availableRaw === undefined) return undefined
    return formatBaseUnitDecimalAmount(availableRaw, owned.asset.metadata.decimals)
  }
  const evm = resolveIntentsEvmAssets([token], getEvmNetworkConfigs(DEFAULT_NETWORK))[0]
  if (!evm) return undefined
  const asset = portfolio.assets.find(candidate => candidate.asset.id === evm.assetId)
  if (!asset || asset.metadata.decimals !== token.decimals) return undefined
  if (
    executionMode === 'private' &&
    asset.balance.privateOnchainRaw === undefined &&
    asset.balance.privateRaw === undefined
  )
    return undefined
  const availableRaw = resolveAccountAvailableRaw(asset.balance, executionMode)
  return formatBaseUnitDecimalAmount(availableRaw, asset.metadata.decimals)
}

const portfolioTokenBalances = new WeakMap<
  PortfolioReadModel,
  {
    readonly receiveTargets: AdditionalReceiveTargetsView | null
    readonly main: WeakMap<RheaSwapToken, string | undefined>
    readonly private: WeakMap<RheaSwapToken, string | undefined>
  }
>()

/** Separates rows that share a protocol asset id, such as native NEAR and wNEAR. */
export function swapTokenBalanceKey(token: {
  readonly assetId: string
  readonly rheaChainId?: string
  readonly rheaAddress?: string
  readonly isNative?: boolean
  readonly decimals?: number
}): string {
  const native = token.isNative === true
  const address = native ? 'native' : (token.rheaAddress ?? '')
  return `${token.rheaChainId ?? ''}:${address}:${token.assetId}:${token.decimals ?? ''}:${native}`
}

export function buildWalletSwapSourceBalances(input: {
  readonly tokens: readonly RheaSwapToken[]
  readonly portfolio: PortfolioReadModel | null
  readonly receiveTargets: AdditionalReceiveTargetsView | null
  readonly zcashAvailable: string
  readonly executionMode: QuoteDepositExecutionMode
}): ReadonlyMap<string, string> {
  const balances = new Map<string, string>()
  let snapshot = input.portfolio ? portfolioTokenBalances.get(input.portfolio) : undefined
  if (input.portfolio && (!snapshot || snapshot.receiveTargets !== input.receiveTargets)) {
    snapshot = {
      receiveTargets: input.receiveTargets,
      main: new WeakMap(),
      private: new WeakMap()
    }
    portfolioTokenBalances.set(input.portfolio, snapshot)
  }
  // Portfolio read models are immutable and account scoped. A new snapshot or
  // receive-target view invalidates these display values; funding modes never mix.
  const cached = snapshot?.[input.executionMode]
  for (const token of input.tokens) {
    if (isZecToken(token)) {
      balances.set(swapTokenBalanceKey(token), input.zcashAvailable)
      continue
    }
    if (!input.portfolio) continue
    const formatted = cached?.has(token)
      ? cached.get(token)
      : formatSwapTokenPortfolioBalance(
          token,
          input.portfolio,
          input.receiveTargets,
          input.executionMode
        )
    cached?.set(token, formatted)
    if (formatted !== undefined) balances.set(swapTokenBalanceKey(token), formatted)
  }
  return balances
}

export function resolveWalletSwapSourceAvailableRaw(
  source: WalletOwnedQuoteAsset,
  executionMode: QuoteDepositExecutionMode
): string | undefined {
  if (source.family === 'near') {
    return readNearSwapBalanceRaw(
      source.asset.balance,
      executionMode === 'private' ? 'incognito' : 'main'
    )
  }
  if (source.family !== 'evm')
    return executionMode === 'main' ? source.asset.balance.availableRaw : undefined
  if (
    executionMode === 'private' &&
    source.asset.balance.privateOnchainRaw === undefined &&
    source.asset.balance.privateRaw === undefined
  )
    return undefined
  return resolveAccountAvailableRaw(source.asset.balance, executionMode)
}

export function resolveSwapSelectorBalanceMode(input: {
  readonly purpose: 'in' | 'out'
  readonly sourceMode: 'main' | 'private'
  readonly destinationMode: 'main' | 'private'
  readonly isPrivateFunding: boolean
  readonly externalRecipient: boolean
}): 'main' | 'private' | null {
  if (input.purpose === 'in') return input.isPrivateFunding ? 'main' : input.sourceMode
  if (input.externalRecipient) return null
  return input.isPrivateFunding ? 'private' : input.destinationMode
}

export function isOrdinaryZcashSwapAmountInsufficient(input: {
  readonly amount: string
  readonly available: string
  readonly pending: string
  readonly spendable: string
}): boolean {
  return (
    getFundingAmountError(
      input.amount,
      { available: input.available, pending: input.pending },
      input.spendable
    ) !== null
  )
}

export function isSwapSourceAmountInsufficient(input: {
  readonly isZecSource: boolean
  readonly amount: string
  readonly amountRaw: string | null
  readonly sourceAvailableRaw: string | null
  readonly sourceSpendableRaw?: string | null
  readonly sourceSelected: boolean
  readonly zcashAvailable: string
}): boolean {
  if (input.isZecSource) return safeBig(input.amount || '0').gt(input.zcashAvailable)
  const comparisonRaw =
    typeof input.sourceSpendableRaw === 'string' &&
    /^(?:0|[1-9][0-9]*)$/.test(input.sourceSpendableRaw)
      ? input.sourceSpendableRaw
      : input.sourceAvailableRaw
  if (comparisonRaw === null) return input.sourceSelected && safeBig(input.amount || '0').gt(0)
  return input.amountRaw !== null && BigInt(input.amountRaw) > BigInt(comparisonRaw)
}

const NEAR_SWAP_RAW_AMOUNT = /^(?:0|[1-9][0-9]*)$/

export function shouldBuildOrdinaryLiveSwapQuote(settlement: NearSwapSettlement | null): boolean {
  return (
    settlement?.kind !== 'direct-wrap' &&
    settlement?.kind !== 'direct-unwrap' &&
    settlement?.kind !== 'unavailable'
  )
}

export function nearNativeSwapSpendableRaw(
  availableRaw: string,
  holdRaw: string | null
): string | null {
  if (
    holdRaw === null ||
    !NEAR_SWAP_RAW_AMOUNT.test(availableRaw) ||
    !NEAR_SWAP_RAW_AMOUNT.test(holdRaw)
  ) {
    return null
  }
  return BigInt(holdRaw) >= BigInt(availableRaw)
    ? '0'
    : (BigInt(availableRaw) - BigInt(holdRaw)).toString()
}

export function nearNativeSwapShortageMessage(input: {
  readonly availableRaw: string
  readonly amountRaw: string | null
  readonly holdRaw: string | null
}): string | null {
  if (
    !NEAR_SWAP_RAW_AMOUNT.test(input.availableRaw) ||
    input.amountRaw === null ||
    !NEAR_SWAP_RAW_AMOUNT.test(input.amountRaw) ||
    (input.holdRaw !== null && !NEAR_SWAP_RAW_AMOUNT.test(input.holdRaw))
  ) {
    return null
  }
  const required = BigInt(input.amountRaw) + (input.holdRaw === null ? 0n : BigInt(input.holdRaw))
  if (required <= BigInt(input.availableRaw)) return null
  return formatNearBalanceShortage(input.availableRaw, required.toString())
}

export function resolveSwapExecutionSourceMode(input: {
  readonly requestedMode: 'main' | 'private'
  readonly isPrivateFunding: boolean
  readonly privateTransferRequested: boolean
  readonly publicPrivacySendRequested: boolean
}): 'main' | 'private' {
  if (input.isPrivateFunding || input.publicPrivacySendRequested) return 'main'
  return input.privateTransferRequested ? 'private' : input.requestedMode
}

export function filterConfidentialFundingSourceTokens(
  tokens: readonly RheaSwapToken[],
  portfolio: PortfolioReadModel | null,
  receiveTargets: AdditionalReceiveTargetsView | null,
  destinationChain: string | null = null,
  sourceAssetId: string | null = null
): readonly RheaSwapToken[] {
  if (!portfolio || !receiveTargets) return []
  const family = sourceAssetId?.startsWith('near:')
    ? 'near'
    : sourceAssetId?.startsWith('eip155:')
      ? 'evm'
      : destinationChain === 'near'
        ? 'near'
        : 'evm'
  return tokens.filter(token => {
    if (isZecToken(token)) return false
    return resolveWalletOwnedQuoteAsset(token, portfolio, receiveTargets)?.family === family
  })
}

const NEAR_IMPLICIT_ACCOUNT = /^[0-9a-f]{64}$/

export function isConfidentialSwapDestinationSupported(
  token: Pick<RheaSwapToken, 'rheaChainId'>
): boolean {
  return token.rheaChainId === 'zcash' || /^[1-9]\d*$/.test(token.rheaChainId)
}

/**
 * Public Send privately stays on one asset. NEAR uses rhea chain "near", which
 * isConfidentialSwapDestinationSupported does not list.
 */
export function isSamePublicPrivateSendDestination(
  source: Pick<
    RheaSwapToken,
    'assetId' | 'blockchain' | 'rheaChainId' | 'rheaAddress' | 'isNative'
  >,
  token: Pick<RheaSwapToken, 'assetId' | 'blockchain' | 'rheaChainId' | 'rheaAddress' | 'isNative'>
): boolean {
  if (token.assetId !== source.assetId || token.blockchain !== source.blockchain) return false
  if (source.rheaChainId === 'near') {
    return (
      token.rheaChainId === 'near' &&
      token.rheaAddress === source.rheaAddress &&
      token.isNative === source.isNative
    )
  }
  return isConfidentialSwapDestinationSupported(token)
}

/** Incognito Swap may receive on NEAR's PEA as well as Zcash and EVM. */
export function isIncognitoSwapDestinationToken(
  token: Pick<RheaSwapToken, 'rheaChainId'>
): boolean {
  return token.rheaChainId === 'near' || isConfidentialSwapDestinationSupported(token)
}

/** Chain shape for an Incognito destination. A ZEC source cannot target ZEC. */
export function isIncognitoSwapDestinationChain(
  token: RheaSwapToken,
  source: RheaSwapToken | null
): boolean {
  if (isZecToken(token)) return !isZecToken(source)
  return token.rheaChainId === 'near' || /^[1-9]\d*$/.test(token.rheaChainId)
}

/**
 * Incognito source listing. A NEAR catalog token can be selected before it has
 * a PEA balance; quote and submit still require that balance.
 */
export function isSelectableNearIncognitoSource(input: {
  readonly blockchain: string
  readonly privateExecutionAddress?: string
  readonly mainAddress?: string
}): boolean {
  const pea = input.privateExecutionAddress
  const main = input.mainAddress
  return (
    input.blockchain === 'near' &&
    Boolean(pea && main && NEAR_IMPLICIT_ACCOUNT.test(pea) && pea !== main)
  )
}

export function filterSwapDestinationTokens(
  tokens: readonly RheaSwapToken[],
  confidentiality: 'basic' | undefined
): readonly RheaSwapToken[] {
  return confidentiality === 'basic'
    ? tokens.filter(isConfidentialSwapDestinationSupported)
    : tokens
}

export function isPrivateSwapDestinationSupported(
  token: RheaSwapToken,
  portfolio: PortfolioReadModel | null,
  receiveTargets: AdditionalReceiveTargetsView | null,
  privateExecutionAddresses: ReadonlyMap<string, string>,
  mode: 'main' | 'private' = 'private',
  zcashAddresses?: Readonly<{ shielded: string; transparent: string }>
): boolean {
  if (!portfolio || !isIncognitoSwapDestinationToken(token)) return false
  if (isZecToken(token)) return Boolean(zcashAddresses?.shielded && zcashAddresses.transparent)
  const target = resolveWalletQuoteReceiveTarget(token, portfolio, receiveTargets)
  if (!target || target.chain.id !== resolveSwapRecipientChainId(token, DEFAULT_NETWORK))
    return false
  if (mode === 'private')
    return Boolean(resolvePrivateQuoteAddress(target, privateExecutionAddresses))
  return token.rheaChainId === 'near'
    ? target.kind === 'near' && target.address.length > 0
    : target.kind === 'evm' && /^0x[0-9a-fA-F]{40}$/.test(target.address)
}

export function filterSelectableSwapDestinationTokens(input: {
  readonly tokens: readonly RheaSwapToken[]
  readonly confidentiality: 'basic' | undefined
  readonly crossChainSendRequested: boolean
  readonly sourceToken: RheaSwapToken | null
  readonly capabilities: CrossChainSendCapabilities
}): readonly RheaSwapToken[] {
  const available = filterSwapDestinationTokens(input.tokens, input.confidentiality)
  return input.crossChainSendRequested
    ? filterCrossChainSendDestinations(input.sourceToken, available, input.capabilities)
    : available
}

export function resolveScopedSwapZcashRecipient(
  selection: Readonly<{ scope: string | null; address: string }>,
  activeScope: string | null,
  network: Network,
  fundingSource?: 'transparent'
): Readonly<{ address: string; error: string | null }> {
  const address = activeScope && selection.scope === activeScope ? selection.address : ''
  const valid =
    fundingSource === 'transparent'
      ? normalizeZcashTransparentRecipient(address, network) === address
      : isZcashPaymentAddress(address, network)
  return Object.freeze({
    address,
    error: address && !valid ? 'Enter a valid Zcash address.' : null
  })
}

export function resolveLockedWalletSwapSourceToken(input: {
  readonly requestedToken: RheaSwapToken | null
  readonly sourceTokens: readonly RheaSwapToken[]
  readonly walletSourceTokens: readonly RheaSwapToken[]
}): RheaSwapToken | null {
  if (!input.requestedToken) return null
  const sourceIdentity = (token: RheaSwapToken) =>
    `${token.assetId}:${token.rheaAddress}:${token.isNative}`
  const walletSourceIds = new Set(input.walletSourceTokens.map(sourceIdentity))
  return (
    input.sourceTokens.find(
      token =>
        walletSourceIds.has(sourceIdentity(token)) &&
        token.assetId === input.requestedToken?.assetId &&
        token.rheaChainId === input.requestedToken.rheaChainId &&
        token.rheaAddress === input.requestedToken.rheaAddress &&
        token.isNative === input.requestedToken.isNative
    ) ?? null
  )
}

function matchesCatalogDestinationAsset(token: RheaSwapToken, destinationAsset: string): boolean {
  return getCrossChainSendWalletAssetId(token) === destinationAsset
}

export function resolveConfidentialFundingDestinationToken(input: {
  readonly tokens: readonly RheaSwapToken[]
  readonly destinationChain: string | null
  readonly destinationAsset: string | null
  readonly portfolio: PortfolioReadModel | null
  readonly receiveTargets: AdditionalReceiveTargetsView | null
}): RheaSwapToken | null {
  const { portfolio } = input
  if (!portfolio) return null
  const owned =
    input.tokens.find(token => {
      if (input.destinationChain === 'near') {
        return matchesNearConfidentialFundingDestination(token, input, portfolio)
      }
      if (String(token.rheaChainId) !== input.destinationChain) return false
      if (!isConfidentialSwapDestinationSupported(token)) return false
      const destination = resolveWalletOwnedQuoteAsset(token, portfolio, input.receiveTargets)
      if (destination?.family !== 'evm') return false
      return input.destinationAsset
        ? token.assetId === input.destinationAsset ||
            destination.asset.asset.id === input.destinationAsset
        : token.isNative
    }) ?? null
  if (owned || !input.destinationAsset) return owned
  return (
    input.tokens.find(token => {
      if (input.destinationChain === 'near') {
        return (
          token.rheaChainId === 'near' &&
          matchesCatalogDestinationAsset(token, input.destinationAsset!)
        )
      }
      return (
        String(token.rheaChainId) === input.destinationChain &&
        isConfidentialSwapDestinationSupported(token) &&
        matchesCatalogDestinationAsset(token, input.destinationAsset!)
      )
    }) ?? null
  )
}

function matchesNearConfidentialFundingDestination(
  token: RheaSwapToken,
  input: {
    readonly destinationAsset: string | null
    readonly receiveTargets: AdditionalReceiveTargetsView | null
  },
  portfolio: PortfolioReadModel
): boolean {
  if (token.rheaChainId !== 'near') return false
  const destination = resolveWalletOwnedQuoteAsset(token, portfolio, input.receiveTargets)
  if (destination?.family !== 'near') return false
  const quoteAsset = nearDirectQuoteAsset({
    ...destination.asset.asset,
    catalogProtocolAssetId: token.assetId
  })
  if (!quoteAsset || nearDirectCatalogToken([token], quoteAsset) !== token) return false
  if (!input.destinationAsset) return token.isNative
  return (
    destination.asset.asset.id === input.destinationAsset ||
    token.assetId === input.destinationAsset
  )
}

export function resolveDisplayedNearSwapSettlement(
  tokenIn: RheaSwapToken | null,
  tokenOut: RheaSwapToken | null
): NearSwapSettlement | null {
  if (!tokenIn || !tokenOut) return null
  return resolveNearSwapSettlement(
    {
      chain: tokenIn.rheaChainId,
      assetId: tokenIn.assetId,
      rheaAddress: tokenIn.rheaAddress,
      contractAddress: tokenIn.contractAddress ?? null,
      isNative: tokenIn.isNative,
      symbol: tokenIn.symbol,
      decimals: tokenIn.decimals
    },
    {
      chain: tokenOut.rheaChainId,
      assetId: tokenOut.assetId,
      rheaAddress: tokenOut.rheaAddress,
      contractAddress: tokenOut.contractAddress ?? null,
      isNative: tokenOut.isNative,
      symbol: tokenOut.symbol,
      decimals: tokenOut.decimals
    }
  )
}

export function buildLiveSwapQuoteRequest(input: {
  readonly tokenIn: RheaSwapToken | null
  readonly tokenOut: RheaSwapToken | null
  readonly amountIn: string
  readonly slippage: number
  readonly quoteMode?: RheaSwapQuoteRequest['quoteMode']
  readonly refundAddress: string
  readonly recipientAddress: string
  readonly privateRecipientAddress?: string
  readonly confidentiality?: 'basic'
  readonly swapType?: RheaSwapQuoteRequest['swapType']
  readonly zcashFundingSource?: FundingSource
  readonly blocked: boolean
}): Readonly<{
  key: string
  scopeKey: string
  amount: string
  request: RheaSwapQuoteRequest
}> | null {
  if (
    !input.tokenIn ||
    !input.tokenOut ||
    !input.amountIn ||
    safeBig(input.amountIn).lte(0) ||
    !input.refundAddress ||
    !input.recipientAddress ||
    (input.privateRecipientAddress !== undefined &&
      input.recipientAddress.toLowerCase() !== input.privateRecipientAddress.toLowerCase()) ||
    input.blocked
  ) {
    return null
  }
  try {
    const amountDecimals =
      input.swapType === 'EXACT_OUTPUT' ? input.tokenOut.decimals : input.tokenIn.decimals
    const amount = parseDisplayUnitAmount(input.amountIn, amountDecimals)
    if (BigInt(amount) <= 0n) return null
    const request: RheaSwapQuoteRequest = {
      fromChain: input.tokenIn.rheaChainId,
      toChain: input.tokenOut.rheaChainId,
      tokenIn: {
        chain: input.tokenIn.rheaChainId,
        address: input.tokenIn.rheaAddress,
        symbol: input.tokenIn.symbol,
        decimals: input.tokenIn.decimals,
        isNative: input.tokenIn.isNative
      },
      tokenOut: {
        chain: input.tokenOut.rheaChainId,
        address: input.tokenOut.rheaAddress,
        symbol: input.tokenOut.symbol,
        decimals: input.tokenOut.decimals,
        isNative: input.tokenOut.isNative
      },
      amountIn: amount,
      slippageBps: Math.round(input.slippage * 100),
      quoteMode: input.quoteMode ?? 'best-price',
      sender: input.refundAddress,
      recipient: input.recipientAddress,
      ...(input.swapType === undefined ? {} : { swapType: input.swapType }),
      ...(input.confidentiality === undefined ? {} : { confidentiality: input.confidentiality })
    }
    return Object.freeze({
      scopeKey: JSON.stringify([
        input.tokenIn.assetId,
        input.tokenIn.isNative,
        input.tokenOut.assetId,
        input.tokenOut.isNative,
        input.zcashFundingSource ?? null,
        { ...request, amountIn: undefined }
      ]),
      key: JSON.stringify([
        input.tokenIn.assetId,
        input.tokenIn.isNative,
        input.tokenOut.assetId,
        input.tokenOut.isNative,
        input.zcashFundingSource ?? null,
        request
      ]),
      amount,
      request
    })
  } catch {
    return null
  }
}

export interface SwapQuoteRefreshTarget {
  readonly scopeKey: string
  readonly amount: string
}

export function createSwapQuoteRefreshTarget(
  request: ReturnType<typeof buildLiveSwapQuoteRequest>
): SwapQuoteRefreshTarget | null {
  if (!request) return null
  return {
    scopeKey: request.scopeKey,
    amount: request.amount
  }
}

export function isSwapQuoteRefreshReady(
  target: SwapQuoteRefreshTarget | null,
  request: ReturnType<typeof buildLiveSwapQuoteRequest>,
  receivedQuoteKey: string | null
): boolean {
  return (
    target !== null &&
    request !== null &&
    request.key === receivedQuoteKey &&
    target.scopeKey === request.scopeKey &&
    target.amount === request.amount
  )
}

/** Skip auto-focus when the user is already editing another text control. */
export function shouldDeferSwapAmountFocus(activeElement: Element | null): boolean {
  if (!activeElement || activeElement === document.body) return false
  const tag = activeElement.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  return activeElement.getAttribute('contenteditable') === 'true'
}
