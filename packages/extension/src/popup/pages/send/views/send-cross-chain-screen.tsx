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
      localDestinations={
        zcashNetworkOption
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
          : []
      }
      onBack={onBack}
      onReturn={destinations.handleCrossChainReturn}
    />
  )
}
