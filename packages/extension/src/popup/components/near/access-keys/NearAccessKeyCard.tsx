import type { ReactNode } from 'react'
import { Icon } from '@iconify/react'
import { parseNearAnyPublicKey } from '@/core/chains/near/keys/public-key'
import { useTranslation } from '@/popup/i18n'
import { nearAccessKeyMessages } from '@/popup/i18n/near-access-key-messages'
import { Button } from '@/popup/components/ui/button'
import { Skeleton } from '@/popup/components/ui/skeleton'
import type { NearAccessKeyBadge } from './types'

const FULL_KEY_BODY_LIMIT = 90

const SCHEME_LABEL = {
  ed25519: 'schemeEd25519',
  'ml-dsa-65': 'schemeMlDsa65',
  secp256k1: 'secp256k1'
} as const

const BADGE_CLASS = {
  primary: 'text-xs font-medium text-primary',
  'not-added': 'text-xs text-muted',
  'not-on-device': 'text-xs text-muted'
} as const satisfies Record<NearAccessKeyBadge, string>

const BADGE_LABEL = {
  primary: 'primary',
  'not-added': 'notAdded',
  'not-on-device': 'notOnThisDevice'
} as const satisfies Record<NearAccessKeyBadge, keyof typeof nearAccessKeyMessages>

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
  scheme,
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
  readonly scheme: 'ed25519' | 'ml-dsa-65' | 'secp256k1'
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
  const schemeLabel = scheme === 'secp256k1' ? SCHEME_LABEL.secp256k1 : t(SCHEME_LABEL[scheme])
  const shownBadge = badge === 'not-added' ? undefined : badge
  const statusBadge =
    shownBadge === 'primary' || shownBadge === 'not-on-device' ? shownBadge : undefined
  const showPrimaryAction = showSetPrimary && !statusBadge
  const secretCount = Number(revealPrivateKey) + Number(revealPhrase)
  return (
    <div className="rounded-xl border border-white/10 bg-card px-4 py-4 text-left">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">{schemeLabel}</span>
        {showRevoke || showPrimaryAction || statusBadge ? (
          <div className="flex shrink-0 items-center gap-2">
            {showRevoke ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="border-danger/40 text-danger"
                disabled={revokeDisabled}
                onClick={onRevoke}
              >
                {t('revoke')}
              </Button>
            ) : null}
            {showPrimaryAction ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={setPrimaryDisabled}
                onClick={onSetPrimary}
              >
                {t('setAsPrimary')}
              </Button>
            ) : statusBadge ? (
              <span className={BADGE_CLASS[statusBadge]}>{t(BADGE_LABEL[statusBadge])}</span>
            ) : null}
          </div>
        ) : null}
      </div>
      <p className="mt-3 text-xs text-muted">{t('publicKey')}</p>
      <div className="mt-2 rounded-lg bg-popover px-3 py-3">
        <p className="break-all font-mono text-sm" title={publicKey}>
          {displayNearAccessKey(publicKey)}
        </p>
      </div>
      {secretCount > 0 ? (
        <div className={`mt-3 grid gap-2 ${secretCount === 2 ? 'grid-cols-2' : 'grid-cols-1'}`}>
          {revealPrivateKey ? (
            <Button
              type="button"
              variant="outline"
              className="h-9 w-full"
              onClick={onRevealPrivateKey}
            >
              <Icon icon="lucide:eye" className="mr-1.5 h-4 w-4" />
              {t('privateKey')}
            </Button>
          ) : null}
          {revealPhrase ? (
            <Button type="button" variant="outline" className="h-9 w-full" onClick={onRevealPhrase}>
              <Icon icon="lucide:eye" className="mr-1.5 h-4 w-4" />
              {t('secretPhrase')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

export function NearAccessKeyListSkeleton({ label }: { readonly label: string }): ReactNode {
  return (
    <div className="space-y-2" role="status" aria-label={label}>
      <NearAccessKeyCardSkeleton />
      <NearAccessKeyCardSkeleton />
    </div>
  )
}

function NearAccessKeyCardSkeleton() {
  return (
    <div className="rounded-xl border border-white/10 bg-card px-4 py-4">
      <div className="flex items-center justify-between">
        <Skeleton className="h-4 w-24" />
        <div className="flex gap-2">
          <Skeleton className="h-8 w-16" />
          <Skeleton className="h-8 w-24" />
        </div>
      </div>
      <Skeleton className="mt-3 h-3 w-16" />
      <Skeleton className="mt-2 h-12 w-full rounded-lg" />
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
      </div>
    </div>
  )
}
