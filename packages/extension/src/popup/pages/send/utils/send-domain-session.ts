import { getFundingSourceUnavailableReason } from '@/core/wallet/funding-source'
import { ZEC_ZCASH_ASSET } from '@/services/clients/near-intents/assets'
import type { ShieldProvider } from '@/popup/services/asset-domains'
import type { FundingSource, KeySource, Network } from '@/types'
import type { SendDomainSession } from '../types'

export function isSendEntryScopeValid(input: {
  readonly sourceWalletId: string | null
  readonly sourceAccountId: string | null
  readonly locationState: unknown
  readonly effectiveWalletId: string | null
  readonly effectiveAccountId: string | null
}): boolean {
  const entryScope = input.locationState as {
    walletId?: unknown
    accountId?: unknown
  } | null
  return (
    (!input.sourceWalletId || input.sourceWalletId === input.effectiveWalletId) &&
    (!input.sourceAccountId || input.sourceAccountId === input.effectiveAccountId) &&
    (typeof entryScope?.walletId !== 'string' || entryScope.walletId === input.effectiveWalletId) &&
    (typeof entryScope?.accountId !== 'string' || entryScope.accountId === input.effectiveAccountId)
  )
}

export function resolveSendOriginPath(input: {
  readonly requestedOriginPath: string | null
  readonly entryScopeValid: boolean
}): string | null {
  const requestedOriginPath = input.requestedOriginPath
  return requestedOriginPath?.startsWith('/') &&
    !requestedOriginPath.startsWith('//') &&
    !requestedOriginPath.includes('\\') &&
    !requestedOriginPath.startsWith('/send') &&
    !requestedOriginPath.startsWith('/transaction-result') &&
    input.entryScopeValid
    ? requestedOriginPath
    : null
}

export function canReturnToSendOrigin(input: {
  readonly originPath: string | null
  readonly locationState: unknown
  readonly currentNetwork: Network
  readonly effectiveWalletId: string | null
  readonly effectiveAccountId: string | null
}): boolean {
  const sendOriginHistory = (
    input.locationState as {
      sendOriginHistory?: {
        originPath?: unknown
        network?: unknown
        walletId?: unknown
        accountId?: unknown
        entryKey?: unknown
      }
    } | null
  )?.sendOriginHistory
  return Boolean(
    input.originPath &&
    sendOriginHistory?.originPath === input.originPath &&
    sendOriginHistory.network === input.currentNetwork &&
    sendOriginHistory.walletId === input.effectiveWalletId &&
    sendOriginHistory.accountId === input.effectiveAccountId &&
    typeof sendOriginHistory.entryKey === 'string' &&
    sendOriginHistory.entryKey.length > 0
  )
}

export function resolveSendReturnTarget(input: {
  readonly originPath: string | null
  readonly canReturnToOriginHistory: boolean
  readonly entryScopeValid: boolean
  readonly shieldActive: boolean
  readonly goBack: () => void
  readonly navigate: (path: string, options?: { replace?: boolean }) => void
}): () => void {
  if (input.originPath) {
    if (input.canReturnToOriginHistory) return input.goBack
    const originPath = input.originPath
    return () => input.navigate(originPath, { replace: true })
  }
  if (!input.entryScopeValid) {
    const destination = input.shieldActive ? '/?domain=shield' : '/'
    return () => input.navigate(destination, { replace: true })
  }
  return input.goBack
}

export function isRequestedZcashShieldProvider(input: {
  readonly entryScopeValid: boolean
  readonly zcashEnabled: boolean
  readonly provider: string | null
}): boolean {
  return input.entryScopeValid && input.zcashEnabled && input.provider === 'zcash-shield'
}

export function resolveSendDomainSession(input: {
  readonly domainSession: SendDomainSession | null
  readonly sendEntryKey: string
  readonly routeKey: string
  readonly entryScopeValid: boolean
  readonly zcashEnabled: boolean
  readonly provider: string | null
  readonly requestedSourceMode: string | null
  readonly initialZcashSource: string | null
  readonly zcashKeySource: KeySource | undefined
  readonly confidentialEnabled: boolean
  readonly accountLoading: boolean
  readonly contextChanging: boolean
  readonly shieldedZcashAvailable: boolean
  readonly defaultZcashFundingSource: FundingSource
  readonly requestedAssetId: string | null
  readonly requestedNetworkId: string | null
  readonly requestedRecipient: string | null
  readonly requestedAmount: string
}): SendDomainSession {
  const requestedZcashProvider = isRequestedZcashShieldProvider({
    entryScopeValid: input.entryScopeValid,
    zcashEnabled: input.zcashEnabled,
    provider: input.provider
  })
  const requestedNearProvider = input.provider === 'near-confidential'
  const transparentZcashRequested =
    requestedZcashProvider && input.initialZcashSource === 'transparent'
  const initialPublicZcash =
    transparentZcashRequested &&
    !getFundingSourceUnavailableReason(input.zcashKeySource, 'transparent')
  const initialSource =
    input.domainSession?.routeKey === input.routeKey
      ? input.domainSession.source
      : transparentZcashRequested
        ? 'main'
        : requestedZcashProvider || input.requestedSourceMode === 'shield'
          ? 'shield'
          : 'main'
  const initialShieldProvider: ShieldProvider = requestedZcashProvider
    ? 'zcash-shield'
    : requestedNearProvider ||
        input.confidentialEnabled ||
        input.accountLoading ||
        input.contextChanging
      ? 'near-confidential'
      : 'zcash-shield'
  if (input.domainSession?.key === input.sendEntryKey) return input.domainSession
  return {
    key: input.sendEntryKey,
    routeKey: input.routeKey,
    source: initialSource,
    publicVisited: initialSource !== 'shield',
    publicRecipient: input.requestedRecipient ?? '',
    publicAmount: input.requestedAmount,
    shieldProvider: initialShieldProvider,
    zcashVisited:
      initialPublicZcash ||
      (initialSource === 'shield' &&
        initialShieldProvider === 'zcash-shield' &&
        input.shieldedZcashAvailable),
    publicZcash: initialPublicZcash,
    zcashInitialFundingSource:
      input.initialZcashSource === 'transparent' &&
      !getFundingSourceUnavailableReason(input.zcashKeySource, 'transparent')
        ? 'transparent'
        : (input.initialZcashSource === 'shielded' ||
              (initialSource === 'shield' && initialShieldProvider === 'zcash-shield')) &&
            !getFundingSourceUnavailableReason(input.zcashKeySource, 'shielded')
          ? 'shielded'
          : input.defaultZcashFundingSource,
    shieldEntry:
      initialSource === 'shield'
        ? {
            assetId:
              initialShieldProvider === 'zcash-shield' ? ZEC_ZCASH_ASSET : input.requestedAssetId,
            networkId: input.requestedNetworkId,
            recipient: input.requestedRecipient ?? '',
            amount: input.requestedAmount,
            provider: 'near-confidential'
          }
        : null
  }
}
