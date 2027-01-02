import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { ChainIcon } from '@/popup/components/common/ChainIcon'
import { Button } from '@/popup/components/ui/button'
import type { AccountNetworkFamily } from '@/core/wallet/account-network-selection'
import { missingFamilyRowLabel } from '../utils/networks'
import evmGroupIcon from '@/images/figma-evm-group.svg'

export function MissingFamilyRow({
  family,
  onAdd
}: {
  readonly family: AccountNetworkFamily
  readonly onAdd: () => void
}) {
  const { t } = useTranslation()
  const name = missingFamilyRowLabel(family)
  const actionName = family === 'evm' ? 'EVM' : name
  return (
    <div className="flex min-h-[64px] min-w-0 items-center gap-3 border-b border-border/40 py-2">
      {family === 'evm' ? (
        <img src={evmGroupIcon} alt="" aria-hidden="true" className="size-8 shrink-0" />
      ) : (
        <ChainIcon chain={family} width={32} height={32} className="shrink-0 rounded-lg" />
      )}
      <span className="min-w-0 flex-1 truncate text-base font-medium">{name}</span>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        aria-label={t('portfolio.addNamedNetwork', { network: actionName })}
        className="shrink-0"
        onClick={onAdd}
      >
        <Icon icon="lucide:plus" width={16} height={16} />
        {t('portfolio.addNetwork', { network: actionName })}
      </Button>
    </div>
  )
}
