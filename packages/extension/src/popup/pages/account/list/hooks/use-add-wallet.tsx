import { AddWalletContent, type AddWalletAction } from '@/popup/components/account/AddWalletContent'
import { openModal } from '@/popup/provider/ModalManager'
import { useNavigate } from '@/popup/provider/Router'
import { openHardwareConnectTab } from '@/lib/hardware-tab'
import { resolveAddWalletNavigation } from '../utils/add-wallet'

export function useAddWallet() {
  const { navigate } = useNavigate()

  return async () => {
    const action = await openModal<AddWalletAction | undefined>({
      className:
        'flex max-h-[calc(100%-16px)] flex-col gap-6 rounded-t-[20px] border-0 bg-popover px-4 pb-10 pt-5 [&>[data-slot=dialog-close]]:right-3 [&>[data-slot=dialog-close]]:top-4 [&>[data-slot=dialog-close]]:opacity-100 [&>[data-slot=dialog-close]>svg]:size-6',
      body: resolve => <AddWalletContent onSelect={resolve} />
    })

    const next = resolveAddWalletNavigation(action)
    if (!next) return
    if (next.type === 'navigate') {
      navigate(next.path)
      return
    }
    openHardwareConnectTab(next.vendor)
  }
}
