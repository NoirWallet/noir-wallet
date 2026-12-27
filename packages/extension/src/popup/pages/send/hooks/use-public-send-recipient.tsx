import { useRef } from 'react'
import { getInitialProductChainDefinitions } from '@/core/chains/registry/product-chain-definitions'
import { isZecToken } from '@/core/chains/swap-token-catalog'
import { isZcashPaymentAddress } from '@/core/zcash/address'
import { useTranslation } from '@/i18n'
import { RecipientSelector } from '@/popup/components/transaction/RecipientSelector'
import type { useLockedQuoteFlow } from '@/popup/pages/transactions/locked-page/hooks/use-locked-quote-flow'
import { openModal } from '@/popup/provider/ModalManager'
import { resolveSwapRecipientChainId } from '@/services/swap/swap-page-model'

export function usePublicSendRecipient(
  flow: ReturnType<typeof useLockedQuoteFlow>,
  scope: string | null
) {
  const { t } = useTranslation()
  const { currentNetwork, state, swap } = flow
  const { tokenOut } = state
  const recipientChainId = resolveSwapRecipientChainId(tokenOut, currentNetwork)
  const recipientNetworkSupported = Boolean(
    recipientChainId &&
    getInitialProductChainDefinitions(currentNetwork).some(chain => chain.id === recipientChainId)
  )
  const recipientContext = JSON.stringify([scope, tokenOut?.assetId])
  const activeRecipientContext = useRef(recipientContext)
  activeRecipientContext.current = recipientContext

  const selectRecipient = async () => {
    if (scope === null || !recipientChainId || !recipientNetworkSupported) return
    await openModal({
      title: t('send.selectRecipient'),
      showCloseButton: true,
      scroll: 'body',
      fixedHeight: true,
      body: (_resolve, close) => (
        <RecipientSelector
          chainId={recipientChainId}
          includeCurrentAccount
          includeUnavailableAccounts
          recipientExecutionMode="main"
          onSelect={address => {
            if (
              activeRecipientContext.current !== recipientContext ||
              (isZecToken(tokenOut) && !isZcashPaymentAddress(address, currentNetwork))
            ) {
              return
            }
            swap.setRecipientAddress(address)
            close()
          }}
        />
      )
    })
  }
  return { recipientNetworkSupported, selectRecipient }
}
