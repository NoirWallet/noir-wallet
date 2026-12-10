import {
  getZcashChainId,
  type ChainDefinition,
  type TransactionAction
} from '@/core/chains/registry'
import { getFundingSourceUnavailableReason } from '@/core/wallet/funding-source'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import type { KeySource, Network } from '@/types/wallet'
import type { AccountNetworksView } from '@/popup/services/account-networks-client'
import type { NearMessageKeyFacts } from '@/core/chains/near/key-capabilities'
import type { ShieldProvider } from '@/popup/services/asset-domains'
import type { ShieldSwapZecSourceKind } from './swap-zec-sources'
import { readEnabledChainFeatureFlags } from '@/config/enabled-chain-feature-flags'
import {
  buildShieldActionPath as buildSharedShieldActionPath,
  navigationShieldProviders
} from '@/services/shield'
import { canManageNearConfidential } from '@/services/shield/providers/near-confidential/config'

export const SHIELD_ACTIONS = [
  { action: 'send', label: 'Send' },
  { action: 'receive', label: 'Receive' },
  { action: 'swap', label: 'Swap' }
] as const

type ShieldAction = (typeof SHIELD_ACTIONS)[number]['action']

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
  return buildSharedShieldActionPath(action, options)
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
  const chains = account?.networks.map(({ chain }) => chain) ?? []
  const zcash = chains.find(chain => chain.id === getZcashChainId(network))
  const otherPublicChains = chains.filter(
    chain =>
      chain.network.kind === network &&
      (chain.family === 'evm' || chain.family === 'bitcoin' || chain.family === 'near')
  )
  const vendor =
    account?.walletSource.kind === 'hardware' ? account.walletSource.hardware.vendor : undefined
  const shieldContext = {
    network,
    account,
    keySource: isZcashHardwareKeySource(vendor) ? vendor : undefined,
    enabledFlags: readEnabledChainFeatureFlags(),
    nearMessageKey: facts
  }
  const canManageNear = canManageNearConfidential(shieldContext)
  const nativeZcash = selectNativeZcashActions(
    zcash,
    isZcashHardwareKeySource(vendor) ? vendor : undefined
  )
  const canSendPublic =
    nativeZcash.canSendPublic ||
    otherPublicChains.some(chain => canSignChainAction(chain, 'native-transfer'))
  const providersFor = (action: ShieldAction): readonly ShieldProvider[] =>
    navigationShieldProviders(action, shieldContext)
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
