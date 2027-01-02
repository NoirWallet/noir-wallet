import { useTranslation } from '@/i18n'
import type { AccountNetworkDisplayGroup } from '@/services/account/account-network-presentation'
import { NetworkIcon } from './network-icon'

export function NetworkPicker({
  loading,
  groups,
  selectedGroupId,
  onSelect
}: {
  readonly loading: boolean
  readonly groups: readonly AccountNetworkDisplayGroup[]
  readonly selectedGroupId: string | undefined
  readonly onSelect: (chainId: string) => void
}) {
  const { t } = useTranslation()
  return (
    <div>
      <p className="mb-2 text-sm text-muted">{t('portfolio.network')}</p>
      {loading ? (
        <div className="h-[46px] animate-pulse rounded-xl bg-card" />
      ) : (
        <div className="space-y-2">
          {groups.map(group => {
            const network = group.networks[0]
            const isSelected = selectedGroupId === group.id
            const label = group.family === 'evm' ? 'EVM' : network.chain.displayName
            return (
              <button
                key={group.id}
                type="button"
                onClick={() => onSelect(network.chain.id)}
                className={`flex w-full items-center justify-between rounded-xl border px-4 py-3 text-left ${
                  isSelected ? 'border-primary bg-card' : 'border-border bg-card'
                }`}
              >
                <span className="flex min-w-0 items-center gap-3">
                  <NetworkIcon group={group} />
                  <span className="min-w-0">
                    <span className="block truncate">{label}</span>
                    {isSelected && group.family === 'near' ? (
                      <span className="mt-1 block text-xs leading-snug text-muted">
                        {t('nearAccessKey.addNewAccessKeyBody')}
                      </span>
                    ) : null}
                  </span>
                </span>
                <span
                  className={`h-4 w-4 shrink-0 rounded-full border ${
                    isSelected ? 'border-4 border-primary' : 'border-muted'
                  }`}
                />
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
