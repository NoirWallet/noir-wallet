import { useState } from 'react'
import { Icon } from '@iconify/react'
import { useTranslation } from '@/popup/i18n'
import { nearAccessKeyMessages } from '@/popup/i18n/near-access-key-messages'
import { InlineError } from '@/popup/components/common/InlineError'
import { Button } from '@/popup/components/ui/button'
import { NearAccessKeyCard } from '@/popup/components/near/access-keys/NearAccessKeyCard'
import { NearKeySecurityStatus } from '@/popup/components/near/access-keys/NearKeySecurityStatus'
import type { NearAccessKeyCardModel, NearAccessKeysScreenModel } from './access-key-screen'

export function NearAccessKeysScreen({
  screen,
  onSelect,
  onImport,
  onAdd
}: {
  readonly screen: NearAccessKeysScreenModel
  readonly onSelect: (publicKey: string) => void
  readonly onImport: () => void
  readonly onAdd: () => void
}) {
  const { t } = useTranslation(nearAccessKeyMessages)
  const [appKeysOpen, setAppKeysOpen] = useState(false)
  return (
    <>
      <div className="page-content space-y-4">
        <div className="flex items-center justify-between gap-3">
          <p className="min-w-0 truncate text-sm">{screen.heading}</p>
          <NearKeySecurityStatus status={screen.securityStatus} />
        </div>
        {screen.readOnlyNotice ? (
          <InlineError tone="muted" message={t(screen.readOnlyNotice)} />
        ) : null}
        <section className="space-y-2">
          <h2 className="text-sm text-muted">{t('fullAccessKeys')}</h2>
          {screen.fullAccess.map(card => (
            <AccessKeyRow
              key={card.publicKey}
              card={card}
              onSelect={card.selectable ? () => onSelect(card.publicKey) : undefined}
            />
          ))}
        </section>
        {screen.appKeys.length > 0 ? (
          <section className="space-y-2">
            <button
              type="button"
              className="flex w-full items-center justify-between text-sm text-muted"
              aria-expanded={appKeysOpen}
              onClick={() => setAppKeysOpen(open => !open)}
            >
              {t('appKeysCount', { count: screen.appKeys.length })}
              <Icon
                icon={appKeysOpen ? 'lucide:chevron-down' : 'lucide:chevron-right'}
                width={16}
                height={16}
              />
            </button>
            {appKeysOpen
              ? screen.appKeys.map(card => <AccessKeyRow key={card.publicKey} card={card} />)
              : null}
          </section>
        ) : null}
        {screen.importVisible ? (
          <button type="button" className="text-sm text-primary" onClick={onImport}>
            {t('importAKey')}
          </button>
        ) : null}
        {screen.footerReason ? (
          <p className="text-xs text-muted">{t(screen.footerReason)}</p>
        ) : null}
      </div>
      {screen.footerVisible ? (
        <div className="page-footer">
          <Button
            type="button"
            className="h-[45px] w-full"
            disabled={screen.addDisabled}
            onClick={onAdd}
          >
            {t('addKey')}
          </Button>
        </div>
      ) : null}
    </>
  )
}

function AccessKeyRow({
  card,
  onSelect
}: {
  readonly card: NearAccessKeyCardModel
  readonly onSelect?: () => void
}) {
  if (card.scheme === 'secp256k1') {
    const className = 'block w-full rounded-xl border border-white/10 bg-card px-4 py-3 text-left'
    const body = (
      <>
        <span className="block text-xs text-muted">secp256k1</span>
        <span className="mt-1 block font-mono text-sm" title={card.publicKey}>
          {truncateNearAccessKey(card.publicKey)}
        </span>
      </>
    )
    if (!onSelect) return <div className={className}>{body}</div>
    return (
      <button type="button" className={className} onClick={onSelect}>
        {body}
      </button>
    )
  }
  return (
    <NearAccessKeyCard
      scheme={card.scheme}
      badge={card.badge ?? undefined}
      publicKey={card.publicKey}
      onSelect={onSelect}
    />
  )
}

function truncateNearAccessKey(value: string): string {
  const splitAt = value.indexOf(':')
  const prefix = splitAt >= 0 ? value.slice(0, splitAt + 1) : ''
  const body = splitAt >= 0 ? value.slice(splitAt + 1) : value
  if (body.length <= 6) return value
  return `${prefix}${body.slice(0, 4)}...${body.slice(-2)}`
}
