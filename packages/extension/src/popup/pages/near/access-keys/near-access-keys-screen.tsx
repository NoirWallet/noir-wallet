import nearAccessKeyAddIcon from '@/images/near-access-key-add.svg'
import { useTranslation } from '@/i18n'
import { InlineError } from '@/popup/components/common/InlineError'
import { NearAccessKeyCard } from '@/popup/components/near/access-keys/NearAccessKeyCard'
import type { NearAccessKeyCardModel, NearAccessKeysScreenModel } from './access-key-screen'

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
  const { t } = useTranslation()
  return (
    <div className="page-content flex flex-col gap-5">
      {screen.readOnlyNotice ? (
        <InlineError tone="muted" message={t(`nearAccessKey.${screen.readOnlyNotice}`)} />
      ) : null}
      {screen.footerVisible ? (
        <div className="flex flex-col gap-3">
          <AccessKeyEntryCard
            title={t('nearAccessKey.addNewAccessKey')}
            body={t('nearAccessKey.addNewAccessKeyBody')}
            action={t('nearAccessKey.addAction')}
            disabled={screen.addDisabled}
            onClick={onAdd}
          />
          {screen.importVisible ? (
            <AccessKeyEntryCard
              title={t('nearAccessKey.addKnownAccessKey')}
              body={t('nearAccessKey.addKnownAccessKeyBody')}
              action={t('nearAccessKey.importAction')}
              onClick={onImport}
            />
          ) : null}
        </div>
      ) : null}
      <section className="flex flex-col gap-3">
        {screen.fullAccess.map(card => {
          return (
            <AccessKeyRow
              key={card.publicKey}
              card={card}
              label={labels?.[card.publicKey] ?? ''}
              pinned={card.badge === 'primary'}
              onEditLabel={onEditLabel ? () => onEditLabel(card.publicKey) : undefined}
              onRevealPrivateKey={() => onRevealPrivateKey(card.publicKey)}
              onRevealPhrase={() => onRevealPhrase(card.publicKey)}
              onRevoke={() => onRevoke(card.publicKey)}
              onSetPrimary={() => onSetPrimary(card.publicKey)}
            />
          )
        })}
      </section>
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

function AccessKeyRow({
  card,
  label,
  pinned = false,
  onEditLabel,
  onRevealPrivateKey,
  onRevealPhrase,
  onRevoke,
  onSetPrimary
}: {
  readonly card: NearAccessKeyCardModel
  readonly label: string
  readonly pinned?: boolean
  readonly onEditLabel?: () => void
  readonly onRevealPrivateKey?: () => void
  readonly onRevealPhrase?: () => void
  readonly onRevoke?: () => void
  readonly onSetPrimary?: () => void
}) {
  const { t } = useTranslation()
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
      revokeHint={card.revokeHint ? t(`nearAccessKey.${card.revokeHint}`) : null}
      showSetPrimary={card.showSetPrimary}
      setPrimaryDisabled={card.setPrimaryDisabled}
      pinned={pinned}
      onRevealPrivateKey={onRevealPrivateKey}
      onRevealPhrase={onRevealPhrase}
      onRevoke={onRevoke}
      onSetPrimary={onSetPrimary}
    />
  )
}
