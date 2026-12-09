import { NormalTokenPicker } from '@/popup/components/tokens/token-picker/normal'
import { TokenSelectorContent } from '@/popup/components/tokens/token-picker/token-selector-dialog'

import { openModal } from '../../../provider/ModalManager'
import type { SwapTokenSelectorViewModel } from '../utils/swap-token-selector-request'

export function openSwapTokenSelector(build: (close: () => void) => SwapTokenSelectorViewModel) {
  return openModal({
    showCloseButton: false,
    scroll: 'body',
    fixedHeight: true,
    className: 'gap-0 p-0',
    body: resolve => {
      const request = build(() => resolve(undefined))
      return (
        <TokenSelectorContent
          title={request.crossChainSendRequested ? 'Select network' : 'Select Token'}
          onBack={() => resolve(undefined)}
        >
          <NormalTokenPicker
            purpose={request.purpose}
            selectedKey={request.selectedKey}
            excludeAssetId={request.excludeAssetId}
            emptyMessage={
              request.purpose === 'swap-source'
                ? 'No source assets are available'
                : 'No destination assets are available'
            }
            swap={{
              ...request.swap,
              onScopeInvalidated: () => resolve(undefined),
              onToken: request.onSelectToken
            }}
            onSelect={() => undefined}
          />
        </TokenSelectorContent>
      )
    }
  })
}
