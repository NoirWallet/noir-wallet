import { useState } from 'react'
import { Icon } from '@iconify/react'
import nearAccessKeyAddIcon from '@/images/near-access-key-add.svg'
import { useTranslation } from '@/popup/i18n'
import { nearAccessKeyMessages } from '@/popup/i18n/near-access-key-messages'
import { InlineError } from '@/popup/components/common/InlineError'
import { NearAccessKeyCard } from '@/popup/components/near/access-keys/NearAccessKeyCard'
import type { NearAccessKeyCardModel, NearAccessKeysScreenModel } from './access-key-screen'

const SCHEME_LABEL = {
  ed25519: 'schemeEd25519',
  'ml-dsa-65': 'schemeMlDsa65'
} as const

export function NearAccessKeysScreen({
  screen,
  labels,
  onEditLabel,
  onRevealPrivateKey,
  onRevealPhrase,
  onRevoke,
  onSetPrimary,
  onImport,
  onAdd
}: {
  readonly screen: NearAccessKeysScreenModel
  readonly labels?: Readonly<Record<string, string>>
  readonly onEditLabel?: (publicKey: string) => void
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
    <div className="page-content flex flex-col gap-5">
      {screen.readOnlyNotice ? (
        <InlineError tone="muted" message={t(screen.readOnlyNotice)} />
      ) : null}
      {screen.footerVisible ? (
        <div className="flex flex-col gap-3">
          <AccessKeyEntryCard
            title={t('addNewAccessKey')}
            body={t('addNewAccessKeyBody')}
            action={t('addAction')}
            disabled={screen.addDisabled}
            onClick={onAdd}
          />
          {screen.importVisible ? (
            <AccessKeyEntryCard
              title={t('addKnownAccessKey')}
              body={t('addKnownAccessKeyBody')}
              action={t('importAction')}
              onClick={onImport}
            />
          ) : null}
        </div>
      ) : null}
      <section className="flex flex-col gap-3">
        {screen.fullAccess.map((card, index) => {
          const stored = labels?.[card.publicKey]
          return (
            <AccessKeyRow
              key={card.publicKey}
              card={card}
              label={stored && stored.length > 0 ? stored : t('keyNumber', { n: index + 1 })}
              onEditLabel={onEditLabel ? () => onEditLabel(card.publicKey) : undefined}
              onRevealPrivateKey={() => onRevealPrivateKey(card.publicKey)}
              onRevealPhrase={() => onRevealPhrase(card.publicKey)}
              onRevoke={() => onRevoke(card.publicKey)}
              onSetPrimary={() => onSetPrimary(card.publicKey)}
            />
          )
        })}
      </section>
      {screen.appKeys.length > 0 ? (
        <section className="flex flex-col gap-3">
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
            ? screen.appKeys.map(card => (
                <AccessKeyRow key={card.publicKey} card={card} label={appKeyLabel(card, t)} />
              ))
            : null}
        </section>
      ) : null}
    </div>
  )
}

function AccessKeyEntryCard({
  title,
  body,
  action,
  disabled = false,
  onClick
}: {
  readonly title: string
  readonly body: string
  readonly action: string
  readonly disabled?: boolean
  readonly onClick: () => void
}) {
  return (
    <button
      type="button"
      className="wallet-interactive relative flex min-h-[76px] w-full items-center gap-3 overflow-hidden rounded-xl border border-white/15 bg-popover px-3 py-2 text-left focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50"
      disabled={disabled}
      onClick={onClick}
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 left-0 w-40 bg-[radial-gradient(circle_at_16px_50%,color-mix(in_srgb,var(--color-primary)_30%,transparent),transparent_70%)]"
      />
      <img
        src={nearAccessKeyAddIcon}
        alt=""
        width={20.071}
        height={32.1418}
        className="relative shrink-0"
      />
      <span className="relative min-w-0 flex-1">
        <span className="block text-[15px] font-bold leading-[1.2] text-white">{title}</span>
        <span className="mt-1 block text-xs leading-[1.2] text-muted">{body}</span>
      </span>
      <span className="relative inline-flex h-7 min-w-[52px] shrink-0 items-center justify-center rounded-lg bg-primary px-2 text-xs font-medium text-primary-foreground">
        {action}
      </span>
    </button>
  )
}

function appKeyLabel(
  card: NearAccessKeyCardModel,
  t: (key: 'schemeEd25519' | 'schemeMlDsa65') => string
): string {
  if (card.scheme === 'secp256k1') return 'secp256k1'
  return t(SCHEME_LABEL[card.scheme])
}

function AccessKeyRow({
  card,
  label,
  onEditLabel,
  onRevealPrivateKey,
  onRevealPhrase,
  onRevoke,
  onSetPrimary
}: {
  readonly card: NearAccessKeyCardModel
  readonly label: string
  readonly onEditLabel?: () => void
  readonly onRevealPrivateKey?: () => void
  readonly onRevealPhrase?: () => void
  readonly onRevoke?: () => void
  readonly onSetPrimary?: () => void
}) {
  return (
    <NearAccessKeyCard
      label={label}
      onEditLabel={onEditLabel}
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
