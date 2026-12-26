import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { DAppRequestHeader } from '@/popup/components/dapp/ApprovalRequestPresentation'
import type { DAppSite } from '@/popup/services/dapp-site'

export function InvalidSigningRequest({
  site,
  message,
  messageRequest
}: {
  readonly site: DAppSite
  readonly message: string
  readonly messageRequest: boolean
}) {
  const { t } = useTranslation()
  return (
    <div className="space-y-5">
      <DAppRequestHeader
        {...site}
        action={t(messageRequest ? 'dapp.signMessage' : 'dapp.reviewTransaction')}
        tone="blocked"
      />
      <div className="space-y-3 rounded-xl border border-danger/40 bg-danger/10 p-4 text-center">
        <Icon icon="lucide:shield-alert" className="mx-auto size-10 text-danger" />
        <h2 className="text-sm font-semibold">{t('dapp.reviewFailed')}</h2>
        <p className="text-xs leading-5 text-foreground/70">{message}</p>
      </div>
    </div>
  )
}
