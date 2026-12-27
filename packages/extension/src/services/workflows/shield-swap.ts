import type { PortfolioReadModel } from '@/core/portfolio'
import type { Network } from '@/types'
import { isFundingSource } from '@/core/zcash/address'
import { isZecToken, type SwapToken } from '@/core/chains/swap-token-catalog'
import { RHEA_SWAP_CHAIN_CATALOG } from '@/core/swap/rhea-swap-request'
import type { IntentsManagedAsset } from '@/services/tokens/intents-managed-assets'
import type { RheaSwapToken } from '@/services/swap/rhea'
import {
  resolveRheaSwapDestinationIdentity,
  type QuoteDepositExecutionMode
} from '@/services/swap/quote-deposit-transfer-client'
import {
  resolveSwapRecipientChainId,
  type SwapSession,
  type SwapSelection
} from '@/services/swap/swap-page-model'
import type { QuoteTerms } from '@/services/swap/quote-review'
import type { ConfidentialFundingPreview, ConfidentialFundingReview } from '@/services/confidential'
import {
  parseShieldSwapZecSourceParam,
  shieldSwapZecSourceParam,
  type ShieldSwapZecSourceKind
} from '@/services/confidential/shield-swap-zec-sources'
import type { ShieldFundingAsset } from '@/services/confidential/shield-transfer'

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

export function confidentialQuoteTerms(
  quote: ConfidentialFundingPreview | ConfidentialFundingReview
): QuoteTerms {
  return 'planId' in quote
    ? {
        expected: quote.expectedOutputRaw,
        minimum: quote.minimumOutputRaw,
        appFeeBps: quote.quoteAppFeeBps,
        withdrawFee: quote.quoteWithdrawFeeRaw
      }
    : {
        expected: quote.amountOutRaw,
        minimum: quote.minimumOutputRaw,
        appFeeBps: quote.appFeeBps
      }
}

export function shieldSwapPreviewTerms(
  preview: ConfidentialFundingPreview,
  operation: ConfidentialFundingReview['operation']
): QuoteTerms {
  return operation === 'swap' ? { appFeeBps: preview.appFeeBps } : confidentialQuoteTerms(preview)
}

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
