import type { HomeAssetDomain } from '@/core/portfolio/domain-balance-policy'
import { buildShieldActionPath } from '@/services/confidential/shield-action-selection'
import type { ShieldProvider } from '@/services/portfolio/asset-domains'

export function buildHomeSendPath(input: {
  readonly isShieldView: boolean
  readonly sendFromNativeShield: boolean
  readonly shieldSendProviders: readonly ShieldProvider[]
  readonly account: { readonly walletId: string; readonly accountId: string } | null
  readonly originPath: string
}): string {
  const useShield = input.isShieldView || input.sendFromNativeShield
  const useNative =
    !input.isShieldView ||
    (input.shieldSendProviders.length === 1 && input.shieldSendProviders[0] === 'zcash-shield')
  return useShield
    ? buildShieldActionPath('send', {
        account: input.account,
        provider: useNative ? 'zcash-shield' : undefined,
        originPath: input.originPath
      })
    : `/send?${new URLSearchParams({ mode: 'public', originPath: input.originPath })}`
}

export function buildHomeSwapPath(input: {
  readonly isShieldView: boolean
  readonly canSwapShield: boolean
  readonly canSwapNativeZec: boolean
  readonly account: { readonly walletId: string; readonly accountId: string } | null
  readonly effectiveWalletId: string | null
  readonly effectiveAccountId: string | null
  readonly assetDomain: HomeAssetDomain
}): string {
  if (input.isShieldView) {
    return buildShieldActionPath('swap', {
      account: input.account,
      provider: !input.canSwapShield && input.canSwapNativeZec ? 'zcash-shield' : undefined
    })
  }
  const query = new URLSearchParams()
  if (input.effectiveWalletId && input.effectiveAccountId) {
    query.set('sourceWalletId', input.effectiveWalletId)
    query.set('sourceAccountId', input.effectiveAccountId)
  }
  query.set('balanceDomain', input.assetDomain)
  return `/swap?${query.toString()}`
}

export function buildHomeReceivePath(input: {
  readonly isShieldView: boolean
  readonly account: { readonly walletId: string; readonly accountId: string } | null
  readonly shieldReceiveProviders: readonly ShieldProvider[]
}): string {
  return input.isShieldView
    ? buildShieldActionPath('receive', {
        account: input.account,
        provider:
          input.shieldReceiveProviders.length === 1 &&
          input.shieldReceiveProviders[0] === 'zcash-shield'
            ? 'zcash-shield'
            : undefined
      })
    : '/receive'
}
