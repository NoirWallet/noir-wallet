import type { Network } from '@/types'
import { useTranslation, type MessageKey, type Translator } from '@/i18n'
import { useWalletStore } from '@/store/wallet-store'
import { ResyncZcashContent } from '../components/account/AccountModals'
import { ZcashSyncSettings } from '../components/account/ZcashSyncSettings'
import { openModal, type OpenModalOptions } from '../provider/ModalManager'
import { useNavigate } from '../provider/Router'

type RecoveryModalOptions = Omit<OpenModalOptions<true | undefined>, 'body'> & {
  body: (controls: {
    network: Network
    isActive: () => boolean
    close: () => void
    onResynced: () => void
  }) => React.ReactNode
}

async function openScopedZcashRecoveryModal(
  walletId: string,
  accountId: string,
  options: RecoveryModalOptions,
  network = useWalletStore.getState().currentNetwork
) {
  const isScopeCurrent = () => {
    const current = useWalletStore.getState()
    return (
      current.currentNetwork === network &&
      current.currentWalletId === walletId &&
      current.currentAccountId === accountId
    )
  }
  if (!isScopeCurrent()) return

  return openModal<true | undefined>({
    ...options,
    body: (resolve, close, signal) => {
      const unsubscribe = useWalletStore.subscribe(() => {
        if (!isScopeCurrent()) close()
      })
      signal.addEventListener('abort', unsubscribe, { once: true })
      return options.body({
        network,
        isActive: () => !signal.aborted && isScopeCurrent(),
        close,
        onResynced: () => resolve(true)
      })
    }
  })
}

export function openZcashResync(
  t: Translator,
  input: {
    walletId: string
    accountId: string
    birthdayHeight: number
    network: Network
    requiredOnNetwork?: Network
    beforeResync?: () => Promise<MessageKey | undefined>
  }
) {
  return openScopedZcashRecoveryModal(
    input.walletId,
    input.accountId,
    {
      title: t('account.resyncZcash'),
      body: controls => <ResyncZcashContent {...input} {...controls} />
    },
    input.network
  )
}

export function useResyncZcash() {
  const { t } = useTranslation()
  const { navigate } = useNavigate()

  return async (
    walletId: string,
    accountId: string,
    birthdayHeight: number,
    requiredOnNetwork?: Network
  ) => {
    const confirmed = await openZcashResync(t, {
      walletId,
      accountId,
      birthdayHeight,
      network: requiredOnNetwork ?? useWalletStore.getState().currentNetwork,
      requiredOnNetwork
    })
    if (confirmed && !requiredOnNetwork) navigate('/')
  }
}

export function useZcashSyncSettings() {
  const { t } = useTranslation()
  const { navigate } = useNavigate()

  return async (input: {
    walletId: string
    accountId: string
    birthdayHeight: number
    initialHistoryDay: string | null
    onHistoryDayChange: (day: string | null) => void
  }) => {
    const confirmed = await openScopedZcashRecoveryModal(input.walletId, input.accountId, {
      title: t('account.syncSettings'),
      scroll: 'body',
      className: 'gap-3 px-4 pt-5 pb-4',
      body: controls => <ZcashSyncSettings {...input} {...controls} />
    })
    if (confirmed) navigate('/')
  }
}
