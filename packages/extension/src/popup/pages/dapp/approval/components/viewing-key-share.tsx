import { useState } from 'react'
import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { LabeledCheckbox } from '@/popup/components/common/LabeledCheckbox'
import { Button } from '@/popup/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger
} from '@/popup/components/ui/dialog'
import { dappSiteLabel, type DAppSite } from '@/popup/services/dapp-site'

export function ViewingKeyShareConfirmation({
  site,
  isLoading,
  onConfirm
}: {
  readonly site: DAppSite
  readonly isLoading: boolean
  readonly onConfirm: () => void
}) {
  const { t } = useTranslation()
  const [acknowledged, setAcknowledged] = useState(false)

  return (
    <Dialog onOpenChange={open => !open && setAcknowledged(false)}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="destructive"
          className="flex-1"
          size="lg"
          disabled={isLoading}
        >
          {t('dapp.shareKey')}
        </Button>
      </DialogTrigger>
      <DialogContent className="rounded-2xl bg-card px-5 pb-5 pt-10 sm:max-w-sm">
        <div className="space-y-3 text-center">
          <div className="mx-auto flex size-14 items-center justify-center rounded-full bg-danger/10 text-danger">
            <Icon icon="lucide:triangle-alert" className="size-7" aria-hidden="true" />
          </div>
          <DialogTitle className="leading-snug">{t('dapp.shareKeyTitle')}</DialogTitle>
          {site.embeddingHost && <p className="wrap-anywhere text-sm">{dappSiteLabel(site, t)}</p>}
          <DialogDescription className="leading-relaxed text-danger">
            {t('dapp.shareKeyWarning')}
          </DialogDescription>
        </div>
        <LabeledCheckbox
          checked={acknowledged}
          onChange={checked => setAcknowledged(checked === true)}
          label={t('dapp.acknowledgeRisk')}
          className="mt-2 min-h-11 gap-3 px-1 [&_[role=checkbox]]:size-5 [&>span]:text-foreground"
          disabled={isLoading}
        />
        <Button
          type="button"
          variant="destructive"
          size="lg"
          disabled={!acknowledged}
          isLoading={isLoading}
          onClick={() => {
            if (acknowledged) onConfirm()
          }}
        >
          {t('dapp.shareKey')}
        </Button>
      </DialogContent>
    </Dialog>
  )
}
