import type { Translator } from '@/i18n/translator'
import { isNearAccessKeyUnavailableMessage } from '@/lib/near-access-key-unavailable'
import {
  nearAccessKeysPath,
  readNearAccessKeyScope
} from '@/popup/pages/near/access-keys/access-key-screen'
import type { TransactionNoticeContent } from '@/popup/components/transaction/TransactionNotice'

export { isNearAccessKeyUnavailableMessage }

export function nearAccessKeyUnavailableNotice(
  message: string | null | undefined,
  t: Translator,
  navigate: (path: string) => void,
  walletId: string | null,
  accountId: string | null
): (TransactionNoticeContent & { readonly message: string }) | null {
  if (!isNearAccessKeyUnavailableMessage(message)) return null
  const scope = readNearAccessKeyScope(walletId, accountId)
  return {
    message: t('send.nearAddFullAccessKey'),
    tone: 'error',
    ...(scope
      ? {
          action: {
            label: t('send.manageKeys'),
            onClick: () => navigate(nearAccessKeysPath(scope))
          }
        }
      : {})
  }
}
