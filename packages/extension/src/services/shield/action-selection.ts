import type { KeySource, Network } from '@/types'
import type { ChainDefinition } from '@/core/chains/registry'
import { matchesWalletNetwork } from '@/core/chains/registry/capabilities'
import { isSendFamily } from '@/services/send/send-family'
import { CHAIN_FAMILY_POLICY, isAdapterFamily } from '@/config/multichain-feature-flags'
import {
  getNetworkExecutionCapabilities,
  type AccountNetworksView
} from '@/services/account/account-networks-client'
import type { NearMessageKeyFacts } from '@/core/chains/near/key-capabilities'
import {
  canSignChainAction,
  nativeShieldActions,
  selectNativeZcashActions
} from '@/services/shield/providers/zcash-shield'
import { nearConfidentialProvider } from '@/services/shield/providers/near-confidential'
import { eligibleShieldProviders, selectShieldProvider } from '@/services/shield/provider-registry'
export {
  canSignChainAction,
  selectNativeZcashActions
} from '@/services/shield/providers/zcash-shield'
import type { ShieldTokenPickerItem } from './transfer'
import type { ShieldProvider } from '@/services/shield/provider-registry'
import { shieldSwapZecSourceParam, type ShieldSwapZecSourceKind } from './swap-zec-sources'
import { hasTokenPickerBalance } from '@/services/tokens/token-selector-visibility'

export const SHIELD_ACTIONS = [
  { action: 'send', labelKey: 'common.send' },
  { action: 'receive', labelKey: 'portfolio.receive' },
  { action: 'swap', labelKey: 'portfolio.swap' }
] as const

export type ShieldProviderAction = (typeof SHIELD_ACTIONS)[number]['action']

export function selectZecShieldSendProvider(input: {
  readonly requested: string | null
  readonly preferConfidential: boolean
  readonly nativeAvailable: boolean
  readonly confidentialAvailable: boolean
}): ShieldProvider {
  const available: ShieldProvider[] = []
  if (input.nativeAvailable) available.push('zcash-shield')
  if (input.confidentialAvailable) available.push('near-confidential')
  const preferred = input.preferConfidential ? 'near-confidential' : 'zcash-shield'
  return selectShieldProvider(available, input.requested, preferred) ?? 'zcash-shield'
}

export function selectZecSendAlternatives(
  confidential: readonly ShieldTokenPickerItem[],
  zecAssetId: string
) {
  return confidential.filter(item => item.assetId === zecAssetId || hasTokenPickerBalance(item))
}

export function buildShieldActionPath(
  action: ShieldProviderAction,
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

function hasPublicAddress(chain: ChainDefinition, network: Network) {
  return (
    isAdapterFamily(chain.family) &&
    CHAIN_FAMILY_POLICY[chain.family].portfolio.publicTransfer &&
    matchesWalletNetwork(chain.network.kind, network) &&
    chain.capabilities.address.status === 'available'
  )
}

export function selectAssetActions(input: {
  readonly chain: ChainDefinition | null | undefined
  readonly account: AccountNetworksView | null | undefined
  readonly network: Network
  readonly keySource: KeySource | undefined
  readonly token: boolean
}) {
  const { chain, account, network, keySource, token } = input
  const nativeZcash = selectNativeZcashActions(
    chain?.family === 'zcash' && matchesWalletNetwork(chain.network.kind, network)
      ? chain
      : undefined,
    keySource
  )
  if (!chain || !hasPublicAddress(chain, network)) {
    return { nativeZcash, canSend: nativeZcash.canSendPublic, canReceive: nativeZcash.canReceive }
  }
  return {
    nativeZcash,
    canSend:
      isSendFamily(chain.family) &&
      getNetworkExecutionCapabilities(account, chain.id, 'main', network).transaction &&
      canSignChainAction(chain, token ? 'token-transfer' : 'native-transfer'),
    canReceive: true
  }
}

export function selectHomeActions(
  account: AccountNetworksView | null,
  network: Network,
  facts?: NearMessageKeyFacts | null
) {
  const context = { account, network, facts }
  const canManageNear = nearConfidentialProvider.isEligible({ ...context, operation: 'send' })
  const chains = account?.networks.map(({ chain }) => chain) ?? []
  const otherPublicChains = chains.filter(chain => hasPublicAddress(chain, network))
  const nativeZcash = nativeShieldActions({ ...context, operation: 'send' })
  const canSendPublic =
    nativeZcash.canSendPublic ||
    otherPublicChains.some(
      chain =>
        isSendFamily(chain.family) &&
        canSignChainAction(chain, 'native-transfer') &&
        getNetworkExecutionCapabilities(account, chain.id, 'main', network).transaction
    )
  const providersFor = (operation: ShieldProviderAction): readonly ShieldProvider[] =>
    eligibleShieldProviders({ ...context, operation })
  return {
    canManageNear,
    canSendPublic,
    canReceivePublic: nativeZcash.canReceive || otherPublicChains.length > 0,
    canShield: canManageNear || nativeZcash.canShield,
    canUnshield: canManageNear || nativeZcash.canSendShield,
    sendFromNativeShield: nativeZcash.canSendShield && !canSendPublic,
    providersFor
  }
}
