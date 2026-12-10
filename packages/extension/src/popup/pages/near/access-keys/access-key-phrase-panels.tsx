import type { ReactNode } from 'react'
import { Icon } from '@iconify/react'
import type { VerificationWordOption } from '@/core/wallet/recovery-phrase-confirmation'
import { cn } from '@/lib/utils'
import nearSecretWarningIcon from '@/images/near-secret-warning.svg'
import { InlineError } from '@/popup/components/common/InlineError'
import { Button } from '@/popup/components/ui/button'
import { Checkbox } from '@/popup/components/ui/checkbox'
import { useTranslation } from '@/popup/i18n'
import { nearAccessKeyMessages } from '@/popup/i18n/near-access-key-messages'
import { NEAR_ACCESS_KEY_LABEL_MAX_LENGTH } from './access-key-labels'

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function highlightPhraseOrdinals(sentence: string, ordinals: readonly string[]): ReactNode {
  const needles = [...new Set(ordinals.filter(item => item.length > 0))].sort(
    (left, right) => right.length - left.length
  )
  if (needles.length === 0) return sentence
  const pattern = new RegExp(`(${needles.map(escapeRegExp).join('|')})`, 'g')
  return sentence.split(pattern).map((part, index) => {
    if (part.length === 0) return null
    return needles.includes(part) ? (
      <span key={index} className="text-primary">
        {part}
      </span>
    ) : (
      <span key={index}>{part}</span>
    )
  })
}

function MaskedActionButton({
  label,
  disabled,
  busy = false,
  onClick
}: {
  readonly label: string
  readonly disabled: boolean
  readonly busy?: boolean
  readonly onClick: () => void
}) {
  return (
    <div className="relative mt-4 shrink-0">
      <Button
        type="button"
        size="wallet"
        className="w-full disabled:opacity-100"
        disabled={disabled}
        isLoading={busy}
        onClick={onClick}
      >
        {label}
      </Button>
      {disabled || busy ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-lg bg-black/50"
        />
      ) : null}
    </div>
  )
}

export function AccessKeyPhraseBackup({
  label,
  words,
  revealed,
  saved,
  onLabel,
  onRevealed,
  onSaved,
  onCopy,
  onContinue
}: {
  readonly label: string
  readonly words: readonly string[]
  readonly revealed: boolean
  readonly saved: boolean
  readonly onLabel: (label: string) => void
  readonly onRevealed: (revealed: boolean) => void
  readonly onSaved: (saved: boolean) => void
  readonly onCopy: () => void
  readonly onContinue: () => void
}) {
  const { t } = useTranslation(nearAccessKeyMessages)
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <label
        htmlFor="near-access-key-create-label"
        className="shrink-0 text-[15px] font-bold leading-[1.2] text-white"
      >
        {t('accessKeyLabel')}
      </label>
      <input
        id="near-access-key-create-label"
        value={label}
        maxLength={NEAR_ACCESS_KEY_LABEL_MAX_LENGTH}
        placeholder={t('accessKeyLabelPlaceholder')}
        autoComplete="off"
        className="mt-2 h-[54px] w-full shrink-0 rounded-xl border-0 bg-white/[0.06] px-[18px] text-base text-white outline-none placeholder:text-white/30"
        onChange={event =>
          onLabel(
            event.target.value.replace(/[\r\n]/g, '').slice(0, NEAR_ACCESS_KEY_LABEL_MAX_LENGTH)
          )
        }
      />
      <p className="mt-4 shrink-0 text-[15px] font-bold leading-[1.2] text-white">
        {t('secretRecoveryPhrase')}
      </p>
      <div className="mt-3 flex shrink-0 items-start gap-2 rounded-[10px] border border-[#febc504d] bg-[#febc500d] px-3 py-2.5">
        <img
          src={nearSecretWarningIcon}
          alt=""
          width={14}
          height={14}
          className="mt-0.5 shrink-0"
        />
        <p className="text-sm leading-[1.2] text-warning">{t('phraseWarning')}</p>
      </div>
      <div
        className={cn('relative mt-4 min-h-0 flex-1', revealed && 'cursor-pointer')}
        tabIndex={revealed ? 0 : undefined}
        aria-label={revealed ? t('hideSecret') : undefined}
        onClick={() => {
          if (!revealed || window.getSelection()?.isCollapsed === false) return
          onRevealed(false)
        }}
        onKeyDown={event => {
          if (!revealed || (event.key !== 'Enter' && event.key !== ' ')) return
          event.preventDefault()
          onRevealed(false)
        }}
      >
        <div
          data-slot="phrase-grid"
          aria-hidden={revealed ? undefined : true}
          className="grid h-full content-start grid-cols-2 gap-x-[13px] gap-y-2.5 overflow-y-auto overscroll-contain"
        >
          {words.map((word, index) => (
            <div
              key={index}
              className="flex h-10 items-center overflow-hidden rounded-lg bg-[#16161b] px-4"
            >
              <span
                className={cn(
                  'w-6 shrink-0 text-sm text-wallet-secondary',
                  !revealed && 'select-none blur-[5px]'
                )}
              >
                {index + 1}
              </span>
              <span
                className={cn(
                  'min-w-0 text-base font-medium text-white',
                  !revealed && 'select-none blur-[5px]'
                )}
              >
                {word}
              </span>
            </div>
          ))}
        </div>
        {revealed ? null : (
          <button
            type="button"
            className="absolute top-1/2 left-1/2 z-10 -translate-x-1/2 -translate-y-1/2 focus-visible:outline-2 focus-visible:outline-ring"
            aria-label={t('revealSecret')}
            onClick={event => {
              event.stopPropagation()
              onRevealed(true)
            }}
          >
            <Icon icon="lucide:eye-off" width={26} height={26} className="text-white" />
          </button>
        )}
      </div>
      <div data-slot="phrase-footer" className="mt-4 shrink-0">
        <div className="flex items-center justify-between gap-3">
          <label className="flex min-w-0 items-center gap-2">
            <Checkbox
              checked={saved}
              className="size-5 rounded border-white/10 bg-[#14110c] shadow-none data-[state=checked]:bg-primary"
              onCheckedChange={checked => onSaved(checked === true)}
            />
            <span className="text-sm text-white/85 select-none">{t('savedIt')}</span>
          </label>
          <button
            type="button"
            className="wallet-interactive inline-flex h-[35px] w-[82px] shrink-0 items-center justify-center gap-1.5 rounded-[6px] bg-wallet-selected text-sm font-medium text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            onClick={onCopy}
          >
            <Icon icon="lucide:copy" width={14} height={14} className="shrink-0" />
            {t('copy')}
          </button>
        </div>
        <MaskedActionButton label={t('continue')} disabled={!saved} onClick={onContinue} />
      </div>
    </div>
  )
}

export function AccessKeyPhraseConfirm({
  first,
  second,
  choices,
  selected,
  selectedPositions,
  errorMessage,
  busy,
  onToggle,
  onSubmit
}: {
  readonly first: string
  readonly second: string
  readonly choices: readonly VerificationWordOption[]
  readonly selected: readonly VerificationWordOption[]
  readonly selectedPositions: readonly string[]
  readonly errorMessage: string | null
  readonly busy: boolean
  readonly onToggle: (option: VerificationWordOption) => void
  readonly onSubmit: () => void
}) {
  const { t } = useTranslation(nearAccessKeyMessages)
  const selectedIds = new Set(selected.map(option => option.optionId))
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <p className="shrink-0 text-[15px] leading-[1.2] text-white">
        {highlightPhraseOrdinals(t('selectPhraseWords', { first, second }), [first, second])}
      </p>
      <div
        data-slot="confirm-choices"
        className="mt-3 min-h-0 flex-1 overflow-y-auto overscroll-contain"
      >
        <div className="flex flex-wrap gap-2">
          {choices.map(option => {
            const pressed = selectedIds.has(option.optionId)
            return (
              <button
                key={option.optionId}
                type="button"
                aria-pressed={pressed}
                className={cn(
                  'inline-flex h-10 items-center rounded-lg border px-3 text-base font-medium text-white',
                  pressed ? 'border-primary bg-primary/10' : 'border-white/15'
                )}
                onClick={() => onToggle(option)}
              >
                {option.word}
              </button>
            )
          })}
        </div>
      </div>
      <div data-slot="confirm-footer" className="shrink-0">
        {selected.length > 0 ? (
          <div className="mt-3 rounded-lg bg-card p-3">
            <p className="mb-2 text-sm text-muted">{t('selectedWords')}</p>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {selected.map((option, index) => {
                const position = selectedPositions[index]
                if (!position) return null
                return (
                  <span key={option.optionId} className="font-mono text-sm text-foreground">
                    {position}: {option.word}
                  </span>
                )
              })}
            </div>
          </div>
        ) : null}
        {errorMessage ? (
          <div className="mt-3">
            <InlineError message={errorMessage} />
          </div>
        ) : null}
        <MaskedActionButton
          label={t('addAction')}
          disabled={selected.length !== 2}
          busy={busy}
          onClick={onSubmit}
        />
      </div>
    </div>
  )
}
