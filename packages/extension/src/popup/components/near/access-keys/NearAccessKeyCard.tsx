import type { ReactNode } from 'react'
import nearAccessKeyEditIcon from '@/images/near-access-key-edit.svg'
import nearAccessKeyRevokeIcon from '@/images/near-access-key-revoke.svg'
import { useTranslation } from '@/i18n'
import { Skeleton } from '@/popup/components/ui/skeleton'
import { Tooltip } from '@/popup/components/ui/tooltip'
import { displayNearAccessKey } from '@/services/chains/near/display-near-access-key'
import type { NearAccessKeyBadge } from './types'

export { displayNearAccessKey }

export function NearAccessKeyCard({
  label,
  onEditLabel,
  badge,
  publicKey,
  revealPrivateKey = false,
  revealPhrase = false,
  showRevoke = false,
  revokeDisabled = false,
  revokeHint = null,
  showSetPrimary = false,
  setPrimaryDisabled = false,
  pinned = false,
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
  readonly revokeHint?: string | null
  readonly showSetPrimary?: boolean
  readonly setPrimaryDisabled?: boolean
  readonly pinned?: boolean
  readonly onRevealPrivateKey?: () => void
  readonly onRevealPhrase?: () => void
  readonly onRevoke?: () => void
  readonly onSetPrimary?: () => void
}) {
  const { t } = useTranslation()
  const statusBadge =
    badge === 'primary' || badge === 'not-on-device' || badge === 'not-added' ? badge : undefined
  const showPrimaryAction =
    showSetPrimary && statusBadge !== 'primary' && statusBadge !== 'not-on-device'
  const secretCount = Number(revealPrivateKey) + Number(revealPhrase)
  return (
    <div
      className={
        pinned
          ? 'relative overflow-hidden rounded-xl border border-warning bg-white/[0.06] px-4 py-4 text-left'
          : 'rounded-xl bg-white/[0.06] px-4 py-4 text-left'
      }
    >
      {pinned ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_16px_50%,color-mix(in_srgb,var(--color-warning)_30%,transparent),transparent_70%)]"
        />
      ) : null}
      <div className={pinned ? 'relative' : undefined}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 truncate text-[15px] font-bold leading-[1.2]" title={label}>
              {label}
            </span>
            {onEditLabel ? (
              <button
                type="button"
                className="wallet-interactive inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted focus-visible:outline-2 focus-visible:outline-primary"
                aria-label={t('nearAccessKey.editKeyLabel')}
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
                  {t('nearAccessKey.setAsPrimaryKey')}
                </button>
              ) : statusBadge === 'primary' ? (
                <span className="inline-flex h-6 items-center rounded-full bg-white/10 px-2.5 text-xs text-white/85">
                  {t('nearAccessKey.primaryKey')}
                </span>
              ) : statusBadge === 'not-on-device' ? (
                <span className="inline-flex h-6 items-center rounded-full bg-danger/10 px-2.5 text-xs text-danger">
                  {t('nearAccessKey.notOnThisDevice')}
                </span>
              ) : null}
              {statusBadge === 'not-added' ? (
                <span className="inline-flex h-6 items-center rounded-full bg-white/10 px-2.5 text-xs text-muted">
                  {t('nearAccessKey.notAdded')}
                </span>
              ) : null}
              {showRevoke ? (
                <RevokeButton disabled={revokeDisabled} hint={revokeHint} onRevoke={onRevoke} />
              ) : null}
            </div>
          ) : null}
        </div>
        <p className="mt-4 text-[15px] font-bold leading-[1.2]">
          {t('nearAccessKey.publicKeyLabel')}
        </p>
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
                {t('nearAccessKey.privateKey')}
              </button>
            ) : null}
            {revealPhrase ? (
              <button
                type="button"
                className="wallet-interactive h-10 rounded-xl bg-white/10 text-[15px] font-medium text-white focus-visible:outline-2 focus-visible:outline-primary"
                onClick={onRevealPhrase}
              >
                {t('nearAccessKey.seedPhrase')}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}

function RevokeButton({
  disabled,
  hint,
  onRevoke
}: {
  readonly disabled: boolean
  readonly hint: string | null
  readonly onRevoke?: () => void
}) {
  const { t } = useTranslation()
  const button = (
    <button
      type="button"
      className="wallet-interactive inline-flex h-6 w-[25px] shrink-0 items-center justify-center rounded-full border border-[#f0616d] focus-visible:outline-2 focus-visible:outline-primary disabled:pointer-events-none disabled:opacity-50"
      aria-label={t('nearAccessKey.revoke')}
      disabled={disabled}
      onClick={onRevoke}
    >
      <img src={nearAccessKeyRevokeIcon} alt="" width={11.2002} height={12} />
    </button>
  )
  if (!disabled || !hint) return button
  return (
    <Tooltip content={hint} side="top" sideOffset={6}>
      <span
        className="inline-flex cursor-not-allowed rounded-full focus-visible:outline-2 focus-visible:outline-primary"
        tabIndex={0}
      >
        {button}
      </span>
    </Tooltip>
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
