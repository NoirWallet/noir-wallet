import { ChainIcon } from '@/popup/components/common/ChainIcon'
import {
  accountNetworkIconChain,
  type AccountNetworkDisplayGroup
} from '@/services/account/account-network-presentation'

export function NetworkIcon({ group }: { readonly group: AccountNetworkDisplayGroup }) {
  if (group.family === 'evm') {
    return (
      <span
        data-slot="chain-icon-group"
        aria-hidden="true"
        className="flex h-8 shrink-0 items-center -space-x-1"
      >
        {group.networks.slice(0, 4).map(network => (
          <ChainIcon
            key={network.chain.id}
            chain={accountNetworkIconChain(network)}
            width={16}
            height={16}
            className="rounded-[4px] ring-1 ring-card"
            showTooltip={false}
          />
        ))}
      </span>
    )
  }

  const network = group.networks[0]
  return (
    <span
      data-slot="chain-icon-group"
      aria-hidden="true"
      className="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-white"
    >
      <ChainIcon
        chain={accountNetworkIconChain(network)}
        className="size-8 rounded-full"
        showTooltip={false}
      />
    </span>
  )
}
