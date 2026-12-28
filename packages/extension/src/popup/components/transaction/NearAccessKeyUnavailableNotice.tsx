import { useTranslation } from '@/i18n'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { resolveEffectiveActiveAccountIdentity } from '@/core/accounts/active-account-identity'
import { useNavigate } from '@/popup/provider/Router'
import { nearAccessKeyUnavailableNotice } from '@/popup/pages/near/access-keys/near-access-key-unavailable'
import { useWalletStore } from '@/store/wallet-store'
import { TransactionNotice, type TransactionNoticeContent } from './TransactionNotice'

export function useNearAccessKeyUnavailableNotice(
  message: string | null | undefined
): TransactionNoticeContent | null {
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const { activeAccount } = useActiveAccountNetworks()
  const identity = resolveEffectiveActiveAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount: activeAccount
  })
  return nearAccessKeyUnavailableNotice(
    message,
    t,
    navigate,
    identity?.walletId ?? null,
    identity?.accountId ?? null
  )
}

export function NearAccessKeyUnavailableNotice({
  message,
  className,
  id
}: {
  readonly message: string | null | undefined
  readonly className?: string
  readonly id?: string
}) {
  const notice = useNearAccessKeyUnavailableNotice(message)
  if (!notice) return null
  return <TransactionNotice {...notice} className={className} id={id} />
}
