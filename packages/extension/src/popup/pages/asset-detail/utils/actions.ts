import type { BalanceTransferIntent } from '@/services/confidential/private-balance-transfer'
import type { FundingSource } from '@/types/wallet'
import type { AssetDomain } from '@/services/portfolio/asset-domains'
import type { PublicZcashSource } from './display'

export function buildPrivateTransferPath(assetId: string, intent: BalanceTransferIntent): string {
  return `/transfer?${new URLSearchParams({
    assetId,
    entry: 'asset-detail',
    from: intent === 'deposit' ? 'public' : 'private',
    to: intent === 'deposit' ? 'private' : 'public',
    mode: 'private',
    intent
  })}`
}

export function buildZcashSendPath(input: {
  readonly source: PublicZcashSource
  readonly originPath: string
  readonly walletId: string | null
  readonly accountId: string | null
}): string {
  const scopeQuery =
    input.walletId && input.accountId
      ? `&sourceWalletId=${encodeURIComponent(input.walletId)}&sourceAccountId=${encodeURIComponent(input.accountId)}`
      : ''
  return `/send?provider=zcash-shield&from=${input.source}&originPath=${encodeURIComponent(input.originPath)}${scopeQuery}`
}

export function buildSendPath(input: {
  readonly assetId: string
  readonly originPath: string
  readonly walletId: string | null
  readonly accountId: string | null
  readonly domain: 'public' | 'private'
  readonly chainFamily: string
}): string {
  const query = new URLSearchParams({
    assetId: input.assetId,
    originPath: input.originPath
  })
  if (input.walletId && input.accountId) {
    query.set('sourceWalletId', input.walletId)
    query.set('sourceAccountId', input.accountId)
  }
  if (input.domain === 'private') query.set('mode', 'private')
  if (input.chainFamily === 'evm' && input.domain === 'public') query.set('sourceMode', 'main')
  return `/send?${query.toString()}`
}

export function buildReceivePath(input: {
  readonly walletId: string
  readonly accountId: string
  readonly chainId: string
  readonly assetId: string
  readonly mode: 'public' | 'incognito'
  readonly fundingSource?: PublicZcashSource
}): string {
  const query = new URLSearchParams({
    walletId: input.walletId,
    accountId: input.accountId,
    chainId: input.chainId,
    assetId: input.assetId,
    mode: input.mode === 'incognito' ? 'incognito' : 'public'
  })
  if (input.fundingSource) query.set('fundingSource', input.fundingSource)
  return `/receive?${query.toString()}`
}

export function buildSwapPath(input: {
  readonly assetId: string
  readonly walletId: string | null
  readonly accountId: string | null
  readonly domain: 'public' | 'private'
  readonly chainFamily: string | undefined
  readonly fundingSource: FundingSource
}): string {
  const query = new URLSearchParams({ source: input.assetId })
  if (input.walletId && input.accountId) {
    query.set('sourceWalletId', input.walletId)
    query.set('sourceAccountId', input.accountId)
  }
  if (input.chainFamily === 'zcash' && input.fundingSource === 'shielded') {
    query.set('balanceDomain', 'shield')
    query.set('shieldZecSource', 'native')
  } else {
    query.set('balanceDomain', input.domain)
    if (input.chainFamily === 'zcash') query.set('fundingSource', input.fundingSource)
  }
  return `/swap?${query.toString()}`
}

export function buildAssetDetailDomainPath(
  searchParams: URLSearchParams,
  domain: AssetDomain
): string {
  const query = new URLSearchParams(searchParams)
  query.set('domain', domain)
  query.delete('history')
  return `/asset-detail?${query}`
}

export function buildAssetDetailInfoPath(searchParams: URLSearchParams): string {
  const query = new URLSearchParams(searchParams)
  query.set('view', 'info')
  return `/asset-detail?${query}`
}

export function buildAddressListPath(walletId: string, accountId: string): string {
  return `/addresses-list?${new URLSearchParams({ walletId, accountId }).toString()}`
}
