import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { DAppRequestHeader } from '@/popup/components/dapp/ApprovalRequestPresentation'
import type { DAppSite } from '@/popup/services/dapp-site'

export function UnknownRequest({ site }: { readonly site: DAppSite }) {
  const { t } = useTranslation()
  return (
    <div className="space-y-5">
      <DAppRequestHeader {...site} action={t('dapp.reviewRequest')} tone="blocked" />
      <div className="rounded-xl border border-danger/40 bg-danger/10 p-4 text-center">
        <Icon icon="lucide:help-circle" className="mx-auto mb-3 size-10 text-danger" />
        <p className="text-sm text-foreground/80">{t('dapp.unknownRequest')}</p>
      </div>
    </div>
  )
}
