import { useTranslation } from '@/i18n'
import { InlineError } from '@/popup/components/common/InlineError'
import { NearAccountDiscoveryList } from '@/popup/components/near/NearAccountDiscoveryList'
import type { PrivateKeyAddressPreview } from '@/services/wallet/private-key-preview'
import { nearDiscoveryListAccounts } from '../utils/near'

export function NearDiscovery({
  preview,
  selectedAccountIds,
  networkMode,
  onSelectedAccountIdsChange,
  onRetry,
  onUseImplicitAccount
}: {
  readonly preview: PrivateKeyAddressPreview
  readonly selectedAccountIds: readonly string[]
  readonly networkMode: 'mainnet' | 'testnet'
  readonly onSelectedAccountIdsChange: (accountIds: readonly string[]) => void
  readonly onRetry: () => void
  readonly onUseImplicitAccount: () => void
}) {
  const { t } = useTranslation()
  const discovery = preview.nearDiscovery
  if (!discovery) return null

  return (
    <>
      <NearAccountDiscoveryList
        mode="multi"
        accounts={nearDiscoveryListAccounts(preview)}
        selectedAccountIds={selectedAccountIds}
        onSelectedAccountIdsChange={onSelectedAccountIdsChange}
        truncated={discovery.truncated}
        emptyState={
          discovery.namedLookup === 'ready'
            ? {
                flow: 'private-key',
                keyScheme: discovery.nearKeyType,
                networkMode
              }
            : undefined
        }
        onRetryBalance={onRetry}
        onCreateNamedAccount={() => undefined}
        onUseImplicitAccount={onUseImplicitAccount}
      />
      {discovery.namedLookup === 'unavailable' && (
        <InlineError
          className="mt-3"
          message={t('onboarding.nearNamedAccountsUnavailable')}
          retryLabel={t('common.retry')}
          onRetry={onRetry}
        />
      )}
    </>
  )
}
