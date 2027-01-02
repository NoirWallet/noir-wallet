import { isRecord } from '@/lib/record'
import { useTranslation } from '@/i18n'
import { WarningBox } from '../ui/WarningBox'
import { DecisionWindow, type SiteApprovalProps } from './ApprovalWindowLayout'
import { ApprovalContextCard, DAppConnectionHeader } from './ApprovalRequestPresentation'

interface WorkbenchConnectApprovalProps extends SiteApprovalProps {
  readonly origin: string
}

function readName(record: Record<string, unknown>, key: string): string | null {
  const value = record[key]
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 256 ? value : null
}

// The background names the active account; a request without both names cannot be approved.
function readNames(data: unknown): { walletName: string; accountName: string } | null {
  if (!isRecord(data)) return null
  const walletName = readName(data, 'walletName')
  const accountName = readName(data, 'accountName')
  return walletName && accountName ? { walletName, accountName } : null
}

export function WorkbenchConnectApproval(props: WorkbenchConnectApprovalProps) {
  const { t } = useTranslation()
  const names = readNames(props.data)
  return (
    <DecisionWindow
      isLoading={props.isLoading}
      onDecision={props.onDecision}
      ready={names !== null}
      confirmLabel={t('dapp.connect')}
      rejectLabel={t('common.cancel')}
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
    </DecisionWindow>
  )
}
