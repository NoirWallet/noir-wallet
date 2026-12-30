import { useTranslation } from '@/i18n'
import { Button } from '../ui/button'
import { WarningBox } from '../ui/WarningBox'
import { ApprovalWindowLayout } from './ApprovalWindowLayout'
import { ApprovalContextCard, DAppConnectionHeader } from './ApprovalRequestPresentation'

interface WorkbenchConnectApprovalProps {
  readonly origin: string
  readonly data: unknown
  readonly domain: string
  readonly pageUrl: string
  readonly favicon?: string
  readonly isLoading: boolean
  readonly onDecision: (approved: boolean) => void
}

function readName(record: Record<string, unknown>, key: string): string | null {
  const value = record[key]
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 256 ? value : null
}

// The background names the active account; a request without both names cannot be approved.
function readNames(data: unknown): { walletName: string; accountName: string } | null {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null
  const record = data as Record<string, unknown>
  const walletName = readName(record, 'walletName')
  const accountName = readName(record, 'accountName')
  return walletName && accountName ? { walletName, accountName } : null
}

export function WorkbenchConnectApproval(props: WorkbenchConnectApprovalProps) {
  const { t } = useTranslation()
  const names = readNames(props.data)
  return (
    <ApprovalWindowLayout
      footer={
        <div className="flex gap-3">
          <Button
            variant="outline"
            className="flex-1"
            onClick={() => props.onDecision(false)}
            disabled={props.isLoading}
            size="lg"
          >
            {t('common.cancel')}
          </Button>
          <Button
            className="flex-1 bg-primary hover:bg-primary/90"
            onClick={() => props.onDecision(true)}
            isLoading={props.isLoading}
            disabled={props.isLoading || names === null}
            size="lg"
          >
            {t('dapp.connect')}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <DAppConnectionHeader
          domain={props.domain}
          pageUrl={props.pageUrl}
          favicon={props.favicon}
          description={t('dapp.taskConnection')}
        />
        {names ? (
          <ApprovalContextCard
            ariaLabel={t('dapp.connection')}
            rows={[
              { label: t('dapp.site'), value: props.origin, code: true },
              { label: t('onboarding.wallet'), value: names.walletName },
              { label: t('portfolio.account'), value: names.accountName }
            ]}
          />
        ) : (
          <WarningBox>{t('dapp.invalidConnection')}</WarningBox>
        )}
      </div>
    </ApprovalWindowLayout>
  )
}
