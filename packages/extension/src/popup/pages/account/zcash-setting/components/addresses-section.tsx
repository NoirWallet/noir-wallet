import { Icon } from '@iconify/react'
import { useTranslation, type MessageKey } from '@/i18n'
import { CopyFeedbackIcon } from '@/popup/components/common/CopyToast'
import { Button } from '@/popup/components/ui/button'
import { Skeleton } from '@/popup/components/ui/skeleton'
import {
  useZcashFundingLabels,
  ZcashFundingBadge
} from '@/popup/components/zcash/ZcashFundingBadge'
import { zcashAddressSource } from '@/services/account/account-network-presentation'
import type {
  AccountNetworkAddressView,
  AccountNetworkView
} from '@/services/account/account-networks-client'
import { formatSortAddress } from '@/lib/format'

export function AddressesSection({
  addressLoading,
  addressError,
  network,
  orderedAddresses,
  isCurrentAccount,
  activeAccount,
  canRotateShielded,
  isRotatingShielded,
  selectingAddress,
  waitingForSync,
  rotationError,
  isCopied,
  onCopyAddress,
  onRotate,
  onOpenHistory
}: {
  readonly addressLoading: boolean
  readonly addressError: MessageKey | null
  readonly network: AccountNetworkView | null
  readonly orderedAddresses: readonly AccountNetworkAddressView[]
  readonly isCurrentAccount: boolean
  readonly activeAccount: boolean
  readonly canRotateShielded: boolean
  readonly isRotatingShielded: boolean
  readonly selectingAddress: string | null
  readonly waitingForSync: boolean | null
  readonly rotationError: string | null
  readonly isCopied: (key: string) => boolean
  readonly onCopyAddress: (address: string, scheme: string) => void
  readonly onRotate: () => void
  readonly onOpenHistory: () => void
}) {
  const { t } = useTranslation()
  const zcashFundingLabels = useZcashFundingLabels()

  return (
    <section
      className="rounded-xl border border-border bg-card p-3"
      aria-labelledby="zcash-addresses-heading"
    >
      <h2 id="zcash-addresses-heading" className="mb-3 text-xs text-muted">
        {t('portfolio.address')}
      </h2>
      {addressLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
        </div>
      ) : addressError ? (
        <p role="alert" className="py-3 text-sm text-muted">
          {t(addressError)}
        </p>
      ) : (
        orderedAddresses.map(address => {
          const source = zcashAddressSource(address)
          if (!source) return null
          const label = zcashFundingLabels[source]
          return (
            <div
              key={`${address.scheme}:${address.value}`}
              className="flex min-h-10 min-w-0 items-center justify-between gap-3"
            >
              <ZcashFundingBadge source={source} />
              <button
                type="button"
                aria-label={t('portfolio.copyTypedAddress', { network: 'Zcash', type: label })}
                title={t('networks.copyAddressWithValue', {
                  type: label,
                  address: address.value
                })}
                className="wallet-interactive flex min-w-0 items-center gap-2 rounded py-1 text-xs hover:text-primary"
                onClick={() => onCopyAddress(address.value, address.scheme)}
              >
                <span className="truncate font-mono">{formatSortAddress(address.value)}</span>
                <CopyFeedbackIcon
                  copied={isCopied(`zcash-${address.scheme}`)}
                  width={15}
                  height={15}
                  className="shrink-0 text-muted"
                />
              </button>
            </div>
          )
        })
      )}
      {!addressLoading && !addressError && network && (
        <div className="mt-2 flex items-center gap-2">
          {isCurrentAccount && (
            <Button
              type="button"
              variant="outline"
              className="h-8 min-w-0 flex-1 gap-1.5 border-border bg-white/[0.03] px-2 text-[11px] text-muted"
              isLoading={isRotatingShielded}
              disabled={!activeAccount || !canRotateShielded || selectingAddress !== null}
              onClick={onRotate}
            >
              <Icon icon="lucide:refresh-cw" width={14} height={14} />
              <span aria-live="polite" className="truncate">
                {isRotatingShielded
                  ? waitingForSync === null
                    ? t('networks.preparingAddress')
                    : waitingForSync
                      ? t('networks.waitingForSync')
                      : t('networks.generatingAddress')
                  : t('networks.generateShieldedAddress')}
              </span>
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            className="h-8 w-8 shrink-0 border-border bg-white/[0.03] p-0 text-muted"
            aria-label={t('networks.shieldAddressHistory')}
            title={t('networks.shieldAddressHistory')}
            aria-haspopup="dialog"
            onClick={onOpenHistory}
          >
            <Icon icon="lucide:history" width={16} height={16} />
          </Button>
        </div>
      )}
      {rotationError && (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {rotationError}
        </p>
      )}
    </section>
  )
}
