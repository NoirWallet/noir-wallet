import {
  getZcashChainId,
  type ChainDefinition,
  type TransactionAction
} from '@/core/chains/registry'
import { getFundingSourceUnavailableReason } from '@/core/wallet/funding-source'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import type { KeySource, Network } from '@/types/wallet'
import type { AccountNetworksView } from './account-networks-client'
import type { NearMessageKeyFacts } from '@/core/chains/near/key-capabilities'
import { canAuthorizeNearConfidentialShield } from './shield-login'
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

export function canSignChainAction(chain: ChainDefinition | undefined, action: TransactionAction) {
  return (
    chain?.capabilities.signing.status === 'available' &&
    chain.capabilities.transaction.status === 'available' &&
    chain.capabilities.transaction.actions.includes(action)
  )
}

export function selectNativeZcashActions(
  chain: ChainDefinition | undefined,
  keySource?: KeySource
) {
  const canSignTransfer = canSignChainAction(chain, 'native-transfer')
  const canSpendTransparent = !getFundingSourceUnavailableReason(keySource, 'transparent')
  return {
    canSendPublic: canSignTransfer && canSpendTransparent,
    canSendShield: canSignTransfer && !getFundingSourceUnavailableReason(keySource, 'shielded'),
    canReceive: chain?.capabilities.address.status === 'available',
    canShield: canSpendTransparent && canSignChainAction(chain, 'shield')
  }
}

export function selectHomeActions(
  account: AccountNetworksView | null,
  network: Network,
  facts?: NearMessageKeyFacts | null
) {
  const mainnet = network === 'mainnet'
  const canManageNear =
    getShieldTransferChainIds(account, mainnet).length > 0 ||
    canAuthorizeNearConfidentialShield(account, mainnet, facts)
  const chains = account?.networks.map(({ chain }) => chain) ?? []
  const zcash = chains.find(chain => chain.id === getZcashChainId(network))
  const otherPublicChains = chains.filter(
    chain =>
      chain.network.kind === network &&
      (chain.family === 'evm' || chain.family === 'bitcoin' || chain.family === 'near')
  )
  const vendor =
    account?.walletSource.kind === 'hardware' ? account.walletSource.hardware.vendor : undefined
  const nativeZcash = selectNativeZcashActions(
    zcash,
    isZcashHardwareKeySource(vendor) ? vendor : undefined
  )
  const canSendPublic =
    nativeZcash.canSendPublic ||
    otherPublicChains.some(chain => canSignChainAction(chain, 'native-transfer'))
  const providersFor = (action: ShieldAction): readonly ShieldProvider[] => {
    const zcashAvailable =
      (action === 'send' && nativeZcash.canSendShield) ||
      (action === 'receive' && nativeZcash.canReceive)
    return [
      ...(canManageNear ? (['near-confidential'] as const) : []),
      ...(zcashAvailable ? (['zcash-shield'] as const) : [])
    ]
  }
  return {
    canManageNear,
    canSendPublic,
    canReceivePublic:
      nativeZcash.canReceive ||
      otherPublicChains.some(chain => chain.capabilities.address.status === 'available'),
    canShield: canManageNear || nativeZcash.canShield,
    canUnshield: canManageNear || nativeZcash.canSendShield,
    sendFromNativeShield: nativeZcash.canSendShield && !canSendPublic,
    providersFor
  }
}
