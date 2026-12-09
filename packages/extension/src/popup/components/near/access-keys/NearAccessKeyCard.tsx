import { useTranslation } from '@/popup/i18n'
import { nearAccessKeyMessages } from '@/popup/i18n/near-access-key-messages'
import type { NearAccessKeyBadge, NearAccessKeyScheme } from './types'

const SCHEME_LABEL = {
  ed25519: 'schemeEd25519',
  'ml-dsa-65': 'schemeMlDsa65'
} as const satisfies Record<NearAccessKeyScheme, keyof typeof nearAccessKeyMessages>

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

// 第 5 节示意保留冒号前的类型，正文只留开头 4 位和结尾 2 位。
function truncateNearAccessKey(value: string): string {
  const splitAt = value.indexOf(':')
  const prefix = splitAt >= 0 ? value.slice(0, splitAt + 1) : ''
  const body = splitAt >= 0 ? value.slice(splitAt + 1) : value
  if (body.length <= 6) return value
  return `${prefix}${body.slice(0, 4)}...${body.slice(-2)}`
}

export function NearAccessKeyCard({
  scheme,
  badge,
  publicKey,
  onSelect
}: {
  readonly scheme: NearAccessKeyScheme
  readonly badge?: NearAccessKeyBadge
  readonly publicKey: string
  readonly onSelect?: () => void
}) {
  const { t } = useTranslation(nearAccessKeyMessages)
  const className = 'block w-full rounded-xl border border-white/10 bg-card px-4 py-3 text-left'
  const body = (
    <>
      <span className="flex items-center justify-between gap-3">
        <span className="text-xs text-muted">{t(SCHEME_LABEL[scheme])}</span>
        {badge ? <span className={BADGE_CLASS[badge]}>{t(BADGE_LABEL[badge])}</span> : null}
      </span>
      <span className="mt-1 block font-mono text-sm" title={publicKey}>
        {truncateNearAccessKey(publicKey)}
      </span>
    </>
  )
  if (!onSelect) return <div className={className}>{body}</div>
  return (
    <button type="button" onClick={onSelect} className={className}>
      {body}
    </button>
  )
}
