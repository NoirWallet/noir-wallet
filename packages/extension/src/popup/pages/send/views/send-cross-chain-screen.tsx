import { resolveChainIconAlias } from '@/lib/chain-icon'
import { isSelectableChainFamily } from '@/popup/services/chain-selection-availability'
import { CrossChainSendAdapter } from '../../swap'
import type { useSendDestinations } from '../hooks/use-send-destinations'
import type { SendEntry } from '../hooks/use-send-entry'

export function SendCrossChainScreen({
  entry,
  destinations,
  onBack
}: {
  readonly entry: SendEntry
  readonly destinations: ReturnType<typeof useSendDestinations>
  readonly onBack: () => void
}) {
  const session = destinations.activeCrossChainSend
  if (!session) return null
  const zcashNetworkOption = destinations.zcashNetworkOption
  return (
    <CrossChainSendAdapter
      draft={session.draft}
      originPath={entry.originPath}
      localDestinations={[
        ...(zcashNetworkOption
          ? [
              {
                option: {
                  id: zcashNetworkOption.chainId,
                  name: zcashNetworkOption.name,
                  icon: zcashNetworkOption.icon
                },
                onSelect: destinations.openPublicZcash
              }
            ]
          : []),
        ...destinations.accountSendChains.flatMap(chain =>
          chain.family === 'near' &&
          chain.transactionAvailable &&
          isSelectableChainFamily('near', __ENABLED_CHAIN_FEATURE_FLAGS__)
            ? [
                {
                  option: {
                    id: chain.id,
                    name: chain.displayName,
                    icon: resolveChainIconAlias(chain.family, chain.displayName, chain.id)
                  },
                  onSelect: () => destinations.selectNativePublicNetwork(chain.id)
                }
              ]
            : []
        )
      ]}
      onBack={onBack}
      onReturn={destinations.handleCrossChainReturn}
    />
  )
}
