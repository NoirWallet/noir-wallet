import nearLogo from '@/images/figma-near-confidential.svg'
import type { NearIntentsToken } from '@/services/clients/near-intents/types'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import type { ShieldProviderPresentation } from '../../types'

export const nearConfidentialPresentation: ShieldProviderPresentation = {
  name: 'NEAR Confidential',
  detailName: 'NEAR Confidential Intents',
  logo: nearLogo,
  tint: '#0c6e57',
  balanceLabel: 'Total balance',
  emptyLabel: 'No shielded assets yet.',
  description() {
    return 'Confidential Intents processes transfers and swaps on a private NEAR shard. Your balance and transaction details stay out of public view.'
  },
  support({ networks, tokens }) {
    const icons = networks.map(chain => ({
      key: chain.id,
      label: chain.displayName,
      iconChain: resolveChainIconAlias(chain.family, chain.displayName, chain.id)
    }))
    return {
      networks: [
        ...(networks.some(network => network.family === 'evm') ? ['evm'] : []),
        ...networks
          .filter(network => network.family !== 'evm')
          .slice(0, 4)
          .map(network => resolveChainIconAlias(network.family, network.displayName))
      ],
      tokens: (tokens ?? []).slice(0, 5).map(token => ({ token })),
      networkLabel: `${networks.length} Supported networks`,
      tokenLabel: `${tokens?.length ?? '—'} Supported tokens`,
      chainIcons: icons
    }
  }
}

export type { NearIntentsToken }
