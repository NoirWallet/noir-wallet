import zcashLogo from '@/images/figma-zcash-shield.svg'
import type { ChainDefinition } from '@/core/chains/registry'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import type { Network } from '@/types'
import type { ShieldProviderPresentation } from '../../types'

const IRONWOOD_ACTIVATION_HEIGHT: Readonly<Record<Network, number>> = {
  mainnet: 3_428_143,
  testnet: 4_134_000
}

const DEFAULT_DESCRIPTION =
  'Shielding moves your ZEC into Zcash’s shielded pool. Transfers within the pool keep both wallet addresses and the amount private.'
const IRONWOOD_DESCRIPTION =
  'Shielding moves your ZEC into Ironwood, Zcash’s shielded pool. Transfers within the pool keep both wallet addresses and the amount private.'

export function isIronwoodActiveAtHeight(network: Network, height: number): boolean {
  return Number.isSafeInteger(height) && height >= IRONWOOD_ACTIVATION_HEIGHT[network]
}

export const zcashShieldPresentation: ShieldProviderPresentation = {
  name: 'Zcash Shield',
  detailName: 'Zcash Shield',
  logo: zcashLogo,
  tint: '#424252',
  balanceLabel: 'Shield balance',
  emptyLabel: 'No shielded assets yet.',
  description(input) {
    return input.zcashHeight !== undefined &&
      isIronwoodActiveAtHeight(input.network, input.zcashHeight)
      ? IRONWOOD_DESCRIPTION
      : DEFAULT_DESCRIPTION
  },
  support(input: { readonly networks: readonly ChainDefinition[] }) {
    return {
      networks: ['zcash'],
      tokens: [{ symbol: 'ZEC', nativeChain: 'zcash' }],
      networkLabel: 'Zcash Supported',
      tokenLabel: 'ZEC Supported',
      chainIcons: input.networks.map(chain => ({
        key: chain.id,
        label: chain.displayName,
        iconChain: resolveChainIconAlias(chain.family, chain.displayName, chain.id)
      }))
    }
  }
}
