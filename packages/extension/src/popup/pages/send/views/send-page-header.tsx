import { PageHeader } from '@/popup/components/common/PageHeader'
import { SwapSettingsButton } from '@/popup/components/swap/SwapSettings'
import { TransactionModeDropdown } from '@/popup/components/transaction/TransactionModeDropdown'
import type { ShieldProvider } from '@/popup/services/asset-domains'

export function SendPageHeader({
  shieldActive,
  shieldProviders,
  onSwitchMode,
  disabled,
  backDisabled,
  onBack
}: {
  readonly shieldActive: boolean
  readonly shieldProviders: readonly ShieldProvider[]
  readonly onSwitchMode: (mode: 'public' | 'private' | 'shield') => void
  readonly disabled: boolean
  readonly backDisabled: boolean
  readonly onBack: () => void
}) {
  return (
    <PageHeader
      title={
        <TransactionModeDropdown
          action="Send"
          value={shieldActive ? 'shield' : 'public'}
          options={shieldProviders.length > 0 ? ['public', 'shield'] : ['public']}
          onChange={onSwitchMode}
          disabled={disabled}
        />
      }
      showBack
      backDisabled={backDisabled}
      rightContent={<SwapSettingsButton disabled={backDisabled} />}
      onBack={onBack}
    />
  )
}
