import { useTranslation } from '@/i18n'
import { ChainIcon } from '@/popup/components/common/ChainIcon'
import { Skeleton } from '@/popup/components/ui/skeleton'
import { accountNetworkIconChain } from '@/services/account/account-network-presentation'
import type { AccountNetworkView } from '@/services/account/account-networks-client'

export function AccountSummary({
  accountName,
  network
}: {
  readonly accountName: string
  readonly network: AccountNetworkView | null
}) {
  const { t } = useTranslation()
  return (
    <section
      className="flex min-w-0 items-center justify-between gap-4 px-1 pb-2"
      aria-label={t('networks.zcashAccount')}
    >
      <span className="text-sm">{t('portfolio.account')}</span>
      <div className="flex min-w-0 items-center gap-2">
        {network ? (
          <ChainIcon
            chain={accountNetworkIconChain(network)}
            width={28}
            height={28}
            className="shrink-0 rounded-lg"
          />
        ) : (
          <Skeleton className="size-7 shrink-0 rounded-lg" />
        )}
        <span className="truncate text-sm" title={accountName}>
          {accountName}
        </span>
      </div>
    </section>
  )
}
