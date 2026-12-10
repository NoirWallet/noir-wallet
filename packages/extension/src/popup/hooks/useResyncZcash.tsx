import type { Network } from '@/types'
import { ResyncZcashContent } from '../components/account/AccountModals'
import { openModal } from '../provider/ModalManager'
import { useNavigate } from '../provider/Router'
import { resyncZcashWallet } from '../services/zcash-settings-client'

export function useResyncZcash() {
  const { navigate } = useNavigate()

  return async (
    walletId: string,
    accountId: string,
    birthdayHeight: number,
    requiredOnNetwork?: Network
  ) => {
    const dismissal = new AbortController()
    const confirmed = await openModal<true | undefined>({
      title: 'Resync Zcash',
      body: (resolve, close) => (
        <ResyncZcashContent
          walletId={walletId}
          accountId={accountId}
          birthdayHeight={birthdayHeight}
          recoveryNetwork={requiredOnNetwork}
          dismissalSignal={dismissal.signal}
          onConfirm={height =>
            resyncZcashWallet({ walletId, accountId, birthdayHeight: height, requiredOnNetwork })
          }
          onConfirmed={() => resolve(true)}
          close={close}
        />
      )
    })
    dismissal.abort()
    if (confirmed && !requiredOnNetwork) navigate('/')
  }
}
