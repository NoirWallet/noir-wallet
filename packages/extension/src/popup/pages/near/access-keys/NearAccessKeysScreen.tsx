import { useState } from 'react'
import { Icon } from '@iconify/react'
import { useTranslation } from '@/popup/i18n'
import { nearAccessKeyMessages } from '@/popup/i18n/near-access-key-messages'
import { InlineError } from '@/popup/components/common/InlineError'
import { Button } from '@/popup/components/ui/button'
import { NearAccessKeyCard } from '@/popup/components/near/access-keys/NearAccessKeyCard'
import type { NearAccessKeyCardModel, NearAccessKeysScreenModel } from './access-key-screen'

export function NearAccessKeysScreen({
  screen,
  onRevealPrivateKey,
  onRevealPhrase,
  onRevoke,
  onSetPrimary,
  onImport,
  onAdd
}: {
  readonly screen: NearAccessKeysScreenModel
  readonly onRevealPrivateKey: (publicKey: string) => void
  readonly onRevealPhrase: (publicKey: string) => void
  readonly onRevoke: (publicKey: string) => void
  readonly onSetPrimary: (publicKey: string) => void
  readonly onImport: () => void
  readonly onAdd: () => void
}) {
  const { t } = useTranslation(nearAccessKeyMessages)
  const [appKeysOpen, setAppKeysOpen] = useState(false)
  return (
    <>
      <div className="page-content space-y-4">
        <p className="min-w-0 truncate text-sm">{screen.heading}</p>
        {screen.readOnlyNotice ? (
          <InlineError tone="muted" message={t(screen.readOnlyNotice)} />
        ) : null}
        <section className="space-y-2">
          <h2 className="text-sm text-muted">{t('fullAccessKeys')}</h2>
          {screen.fullAccess.map(card => (
            <AccessKeyRow
              key={card.publicKey}
              card={card}
              onRevealPrivateKey={() => onRevealPrivateKey(card.publicKey)}
              onRevealPhrase={() => onRevealPhrase(card.publicKey)}
              onRevoke={() => onRevoke(card.publicKey)}
              onSetPrimary={() => onSetPrimary(card.publicKey)}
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
      </div>
      {screen.footerVisible ? (
        <div className="page-footer space-y-2">
          {screen.importVisible ? (
            <Button type="button" variant="outline" className="h-[45px] w-full" onClick={onImport}>
              {t('importKey')}
            </Button>
          ) : null}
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
  onRevealPrivateKey,
  onRevealPhrase,
  onRevoke,
  onSetPrimary
}: {
  readonly card: NearAccessKeyCardModel
  readonly onRevealPrivateKey?: () => void
  readonly onRevealPhrase?: () => void
  readonly onRevoke?: () => void
  readonly onSetPrimary?: () => void
}) {
  return (
    <NearAccessKeyCard
      scheme={card.scheme}
      badge={card.badge ?? undefined}
      publicKey={card.publicKey}
      revealPrivateKey={card.revealPrivateKey}
      revealPhrase={card.revealPhrase}
      showRevoke={card.showRevoke}
      revokeDisabled={card.revokeDisabled}
      showSetPrimary={card.showSetPrimary}
      setPrimaryDisabled={card.setPrimaryDisabled}
      onRevealPrivateKey={onRevealPrivateKey}
      onRevealPhrase={onRevealPhrase}
      onRevoke={onRevoke}
      onSetPrimary={onSetPrimary}
    />
  )
}
