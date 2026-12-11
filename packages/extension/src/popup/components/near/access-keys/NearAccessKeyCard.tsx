import type { ReactNode } from 'react'
import nearAccessKeyEditIcon from '@/images/near-access-key-edit.svg'
import nearAccessKeyRevokeIcon from '@/images/near-access-key-revoke.svg'
import { parseNearAnyPublicKey } from '@/core/chains/near/keys/public-key'
import { useTranslation } from '@/popup/i18n'
import { nearAccessKeyMessages } from '@/popup/i18n/near-access-key-messages'
import { Skeleton } from '@/popup/components/ui/skeleton'
import type { NearAccessKeyBadge } from './types'

const FULL_KEY_BODY_LIMIT = 90

export function displayNearAccessKey(value: string): string {
  if (value.startsWith('ml-dsa-65:')) {
    try {
      const parsed = parseNearAnyPublicKey(value)
      if (parsed.scheme === 'ml-dsa-65') return parsed.publicKeyHash
    } catch {
      // A value that is not a real public key keeps the length cap below.
    }
  }
  const splitAt = value.indexOf(':')
  const body = splitAt >= 0 ? value.slice(splitAt + 1) : value
  if (body.length <= FULL_KEY_BODY_LIMIT) return value
  const prefix = splitAt >= 0 ? value.slice(0, splitAt + 1) : ''
  return `${prefix}${body.slice(0, 4)}...${body.slice(-2)}`
}

export function NearAccessKeyCard({
  label,
  onEditLabel,
  badge,
  publicKey,
  revealPrivateKey = false,
  revealPhrase = false,
  showRevoke = false,
  revokeDisabled = false,
  showSetPrimary = false,
  setPrimaryDisabled = false,
  onRevealPrivateKey,
  onRevealPhrase,
  onRevoke,
  onSetPrimary
}: {
  readonly label: string
  readonly onEditLabel?: () => void
  readonly badge?: NearAccessKeyBadge
  readonly publicKey: string
  readonly revealPrivateKey?: boolean
  readonly revealPhrase?: boolean
  readonly showRevoke?: boolean
  readonly revokeDisabled?: boolean
  readonly showSetPrimary?: boolean
  readonly setPrimaryDisabled?: boolean
  readonly onRevealPrivateKey?: () => void
  readonly onRevealPhrase?: () => void
  readonly onRevoke?: () => void
  readonly onSetPrimary?: () => void
}) {
  const { t } = useTranslation(nearAccessKeyMessages)
  const shownBadge = badge === 'not-added' ? undefined : badge
  const statusBadge =
    shownBadge === 'primary' || shownBadge === 'not-on-device' ? shownBadge : undefined
  const showPrimaryAction = showSetPrimary && !statusBadge
  const secretCount = Number(revealPrivateKey) + Number(revealPhrase)
  return (
    <div className="rounded-xl bg-white/[0.06] px-4 py-4 text-left">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 truncate text-[15px] font-bold leading-[1.2]" title={label}>
            {label}
          </span>
          {onEditLabel ? (
            <button
              type="button"
              className="wallet-interactive inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted focus-visible:outline-2 focus-visible:outline-primary"
              aria-label={t('editKeyLabel')}
              onClick={onEditLabel}
            >
              <img src={nearAccessKeyEditIcon} alt="" width={10.9999} height={11} />
            </button>
          ) : null}
        </div>
        {showRevoke || showPrimaryAction || statusBadge ? (
          <div className="flex shrink-0 items-center gap-1.5">
            {showPrimaryAction ? (
              <button
                type="button"
                className="wallet-interactive inline-flex h-6 items-center rounded-full border border-primary px-2.5 text-xs text-primary focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50"
                disabled={setPrimaryDisabled}
                onClick={onSetPrimary}
              >
                {t('setAsPrimaryKey')}
              </button>
            ) : statusBadge === 'primary' ? (
              <span className="inline-flex h-6 items-center rounded-full bg-white/10 px-2.5 text-xs text-white/85">
                {t('primaryKey')}
              </span>
            ) : statusBadge === 'not-on-device' ? (
              <span className="inline-flex h-6 items-center rounded-full bg-white/10 px-2.5 text-xs text-muted">
                {t('notOnThisDevice')}
              </span>
            ) : null}
            {showRevoke ? (
              <button
                type="button"
                className="wallet-interactive inline-flex h-6 w-[25px] shrink-0 items-center justify-center rounded-full border border-[#f0616d] focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50"
                aria-label={t('revoke')}
                disabled={revokeDisabled}
                onClick={onRevoke}
              >
                <img src={nearAccessKeyRevokeIcon} alt="" width={11.2002} height={12} />
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      <p className="mt-4 text-[15px] font-bold leading-[1.2]">{t('publicKeyLabel')}</p>
      <p className="mt-2 break-all font-mono text-xs leading-[1.2] text-muted" title={publicKey}>
        {displayNearAccessKey(publicKey)}
      </p>
      {secretCount > 0 ? (
        <div
          className={`mt-4 grid gap-[11px] ${secretCount === 2 ? 'grid-cols-2' : 'grid-cols-1'}`}
        >
          {revealPrivateKey ? (
            <button
              type="button"
              className="wallet-interactive h-10 rounded-xl bg-white/10 text-[15px] font-medium text-white focus-visible:outline-2 focus-visible:outline-primary"
              onClick={onRevealPrivateKey}
            >
              {t('privateKey')}
            </button>
          ) : null}
          {revealPhrase ? (
            <button
              type="button"
              className="wallet-interactive h-10 rounded-xl bg-white/10 text-[15px] font-medium text-white focus-visible:outline-2 focus-visible:outline-primary"
              onClick={onRevealPhrase}
            >
              {t('seedPhrase')}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

export function NearAccessKeyListSkeleton({ label }: { readonly label: string }): ReactNode {
  return (
    <div className="space-y-5" role="status" aria-label={label}>
      <Skeleton className="h-[76px] w-full rounded-xl" />
      <div className="space-y-3">
        <NearAccessKeyCardSkeleton />
        <NearAccessKeyCardSkeleton />
      </div>
    </div>
  )
}

function NearAccessKeyCardSkeleton() {
  return (
    <div className="rounded-xl bg-white/[0.06] px-4 py-4">
      <div className="flex items-center justify-between">
        <Skeleton className="h-4 w-16" />
        <Skeleton className="h-6 w-20 rounded-full" />
      </div>
      <Skeleton className="mt-4 h-4 w-20" />
      <Skeleton className="mt-2 h-8 w-full" />
      <div className="mt-4 grid grid-cols-2 gap-[11px]">
        <Skeleton className="h-10 w-full rounded-xl" />
        <Skeleton className="h-10 w-full rounded-xl" />
      </div>
    </div>
  )
}
