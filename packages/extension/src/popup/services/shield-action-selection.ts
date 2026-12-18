import type { PortfolioReadModel } from '@/core/portfolio'
import type { AssetPriceReadModel } from '@/core/prices'
import type { Network } from '@/types/wallet'
import type { AccountNetworksView } from './account-networks-client'
import { summarizeNearConfidentialHoldings } from '@/core/portfolio/near-confidential-holdings'
import { getShieldTransferChainIds, type ShieldTokenPickerItem } from './shield-transfer'
import type { ShieldProvider } from './asset-domains'
import { shieldSwapZecSourceParam, type ShieldSwapZecSourceKind } from './shield-swap-zec-sources'
import { hasTokenPickerBalance } from './token-selector-visibility'

export const SHIELD_ACTIONS = [
  { action: 'send', labelKey: 'common.send' },
  { action: 'receive', labelKey: 'portfolio.receive' },
  { action: 'swap', labelKey: 'portfolio.swap' }
] as const

type ShieldAction = (typeof SHIELD_ACTIONS)[number]['action']

export function selectZecShieldSendProvider(input: {
  readonly requested: string | null
  readonly preferConfidential: boolean
  readonly nativeAvailable: boolean
  readonly confidentialAvailable: boolean
}): ShieldProvider {
  if (!input.confidentialAvailable) return 'zcash-shield'
  if (!input.nativeAvailable) return 'near-confidential'
  if (input.requested === 'zcash-shield' || input.requested === 'near-confidential')
    return input.requested
  return input.preferConfidential ? 'near-confidential' : 'zcash-shield'
}

export function selectZecSendAlternatives(
  confidential: readonly ShieldTokenPickerItem[],
  zecAssetId: string
) {
  return confidential.filter(item => item.assetId === zecAssetId || hasTokenPickerBalance(item))
}

export function buildShieldActionPath(
  action: ShieldAction,
  options: {
    readonly provider?: ShieldProvider
    readonly assetId?: string | null
    readonly account?: { readonly walletId: string; readonly accountId: string } | null
    readonly originPath?: string
    readonly shieldZecSource?: ShieldSwapZecSourceKind
  } = {}
): string {
  const { provider, assetId, account, originPath, shieldZecSource } = options
  const query = new URLSearchParams()
  if (provider) query.set('provider', provider)
  if (assetId) query.set(action === 'swap' ? 'source' : 'assetId', assetId)
  if (account) {
    query.set(action === 'receive' ? 'walletId' : 'sourceWalletId', account.walletId)
    query.set(action === 'receive' ? 'accountId' : 'sourceAccountId', account.accountId)
  }
  if (action === 'receive') {
    query.set('mode', 'shield')
    return `/receive?${query}`
  }
  if (action === 'send') {
    query.set('sourceMode', 'shield')
    if (originPath) query.set('originPath', originPath)
    return `/send?${query}`
  }
  query.set('balanceDomain', 'shield')
  const zecSource = shieldZecSource ?? (provider === 'zcash-shield' ? 'native-shielded' : null)
  if (zecSource) query.set('shieldZecSource', shieldSwapZecSourceParam(zecSource))
  return `/swap?${query}`
}

export function selectShieldActions(input: {
  readonly model: PortfolioReadModel | null
  readonly prices: AssetPriceReadModel | null
  readonly account: AccountNetworksView | null
  readonly network: Network
}) {
  const { model, prices, account, network } = input
  const near = summarizeNearConfidentialHoldings(model, prices)
  const canManageNear = getShieldTransferChainIds(account, network === 'mainnet').length > 0
  const hasZcash = account?.networks.some(item => item.chain.family === 'zcash') ?? false
  const providersFor = (action: ShieldAction): readonly ShieldProvider[] => {
    const nearAvailable = canManageNear
    const zcashAvailable = action !== 'swap' && hasZcash
    return [
      ...(nearAvailable ? (['near-confidential'] as const) : []),
      ...(zcashAvailable ? (['zcash-shield'] as const) : [])
    ]
  }
  return {
    near,
    canManageNear,
    hasZcash,
    providersFor
  }
}
