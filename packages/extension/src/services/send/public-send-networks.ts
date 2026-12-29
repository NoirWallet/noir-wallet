import type { ChainFeatureFlagValue } from '@/config/multichain-feature-flags'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import { isSelectableChainFamily } from '@/services/account/chain-selection-availability'
import { sortTokenSelectorNetworks } from '@/services/tokens/token-selector-chain-order'
import {
  createCrossChainSendCapabilities,
  getSendDestinationDescriptor,
  isBridgeFamily,
  type CrossChainSendDraft,
  type listPublicSendRouteChains
} from './cross-chain-send-assets'
import { readEvmSendDestinationSupport } from './evm-send-catalog'
import type { SendAsset } from './send-asset-order'
import type { SendFamily } from './send-family'

interface NetworkIdentity {
  readonly id: string
  readonly family: string
  readonly displayName: string
}

export interface PublicSendNetworkChain extends NetworkIdentity {
  readonly transactionAvailable: boolean
}

export interface PublicSendNetworkOption {
  readonly chainId: string
  readonly name: string
  readonly icon: string
  readonly switchesAsset: boolean
}

export type PublicSendNetworkAction = 'ignore' | 'zcash' | 'native' | 'cross-chain'

type RouteChains = ReturnType<typeof listPublicSendRouteChains>

export function resolvePublicSendDraft(input: {
  change: 'network' | 'asset'
  source: SendAsset
  draft: Pick<CrossChainSendDraft, 'destinationChainId' | 'recipient' | 'amount'>
  chains: RouteChains
  enabledFlags: readonly ChainFeatureFlagValue[]
  allowCrossChain: boolean
}): CrossChainSendDraft | null {
  const { source, draft, chains, enabledFlags } = input
  const sourceAssetId = source.asset.asset.id
  const sourceChain = source.chain.chain
  const { destinationChainId, recipient, amount } = draft
  const destination = chains.find(item => item.chain.id === destinationChainId)?.chain
  const sameFamily = destination?.family === sourceChain.family
  const capabilities = createCrossChainSendCapabilities(enabledFlags)
  const canBridge =
    input.allowCrossChain &&
    destination &&
    getSendDestinationDescriptor(destination, sourceChain.id, capabilities, enabledFlags)
  if (canBridge) {
    const support = readEvmSendDestinationSupport({
      sourceAssetId,
      destinationChainId,
      capabilities
    })
    if (support.status !== 'unavailable') {
      return {
        sourceAssetId,
        destinationChainId,
        destinationAssetId: support.destinationAssetId,
        recipient: input.change === 'asset' || sameFamily ? recipient : '',
        amount
      }
    }
  }
  if (input.change === 'network') return null
  return {
    sourceAssetId,
    destinationAssetId: sourceAssetId,
    destinationChainId: sourceChain.id,
    recipient: sameFamily ? recipient : '',
    amount
  }
}

const nativeSwitchTargets = new Map<string, readonly SendFamily[]>([
  ['evm', ['near']],
  ['solana', ['near']],
  ['near', ['evm', 'solana', 'near']],
  ['zcash', ['evm', 'solana', 'near']]
])

export function canSwitchPublicSendToNative(
  sourceFamily: string,
  destination: PublicSendNetworkChain,
  enabledFlags: readonly ChainFeatureFlagValue[]
) {
  return (
    destination.transactionAvailable &&
    isSelectableChainFamily(destination.family, enabledFlags) &&
    nativeSwitchTargets.get(sourceFamily)?.some(family => family === destination.family) === true
  )
}

function toOption(chain: NetworkIdentity, switchesAsset: boolean): PublicSendNetworkOption {
  return {
    chainId: chain.id,
    name: chain.displayName,
    icon: resolveChainIconAlias(chain.family, chain.displayName, chain.id),
    switchesAsset
  }
}

/**
 * Public Send network list. EVM, Solana, and NEAR keep same-asset bridge destinations
 * when those chains are cross-chain candidates. Zcash, and account chains outside that
 * candidate list, switch the form to that chain's public transfer instead.
 */
export function buildPublicSendDestinationNetworks(input: {
  readonly source: NetworkIdentity
  readonly accountChains: readonly PublicSendNetworkChain[]
  readonly crossChainChains: readonly NetworkIdentity[]
  readonly zcash: Readonly<{ chainId: string; name: string; icon: string }> | null
  readonly enabledFlags: readonly ChainFeatureFlagValue[]
}): readonly PublicSendNetworkOption[] {
  const sourceFamily = input.source.family
  const sourceOption =
    input.zcash && sourceFamily === 'zcash' && input.zcash.chainId === input.source.id
      ? {
          chainId: input.source.id,
          name: input.zcash.name,
          icon: input.zcash.icon,
          switchesAsset: false
        }
      : toOption(input.source, false)
  const bridgeSource = isBridgeFamily(sourceFamily)
  const bridged = bridgeSource
    ? input.crossChainChains
        .filter(chain => chain.id !== input.source.id && isBridgeFamily(chain.family))
        .map(chain => toOption(chain, false))
    : []
  const switches: PublicSendNetworkOption[] = []
  if (input.zcash && input.zcash.chainId !== input.source.id && bridgeSource) {
    switches.push({ ...input.zcash, switchesAsset: true })
  }
  switches.push(
    ...input.accountChains
      .filter(
        chain =>
          chain.id !== input.source.id &&
          canSwitchPublicSendToNative(sourceFamily, chain, input.enabledFlags)
      )
      .map(chain => toOption(chain, true))
  )
  const seen = new Set<string>()
  const unique = [sourceOption, ...bridged, ...switches].filter(option => {
    if (seen.has(option.chainId)) return false
    seen.add(option.chainId)
    return true
  })
  return sortTokenSelectorNetworks(unique, option => ({ id: option.chainId, name: option.name }))
}

export function resolvePublicSendNetworkAction(input: {
  readonly destinationChainId: string
  readonly sourceChainId: string
  readonly options: readonly Pick<PublicSendNetworkOption, 'chainId' | 'switchesAsset'>[]
  readonly zcashChainId: string | null
  readonly crossChainChainIds: readonly string[]
}): PublicSendNetworkAction {
  if (input.destinationChainId === input.sourceChainId) return 'ignore'
  const option = input.options.find(item => item.chainId === input.destinationChainId)
  if (option?.switchesAsset) return option.chainId === input.zcashChainId ? 'zcash' : 'native'
  return input.crossChainChainIds.includes(input.destinationChainId) ? 'cross-chain' : 'ignore'
}
