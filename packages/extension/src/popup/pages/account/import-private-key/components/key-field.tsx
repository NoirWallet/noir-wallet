import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { cn } from '@/lib/utils'
import { PRIVATE_KEY_IMPORT_MAX_CHARACTERS } from '@/core/keyring/application/private-key-import-detection'

export function KeyField({
  privateKey,
  visible,
  disabled,
  onChange,
  onVisibleChange
}: {
  readonly privateKey: string
  readonly visible: boolean
  readonly disabled: boolean
  readonly onChange: (value: string) => void
  readonly onVisibleChange: (visible: boolean) => void
}) {
  const { t } = useTranslation()

  return (
    <div>
      <label htmlFor="private-key-value" className="mb-5 block text-sm leading-5 text-muted">
        {t('account.privateKey')}
      </label>
      <div className="relative">
        <textarea
          id="private-key-value"
          value={privateKey}
          maxLength={PRIVATE_KEY_IMPORT_MAX_CHARACTERS}
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          disabled={disabled}
          onChange={event => onChange(event.target.value)}
          placeholder={t('account.enterPrivateKey')}
          className={cn(
            'block h-[142px] w-full resize-none overflow-y-auto rounded-lg border-0 bg-popover px-3 py-3 pr-10 text-sm leading-5 placeholder:text-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60',
            !visible && privateKey && '[-webkit-text-security:disc]'
          )}
        />
        {privateKey && (
          <button
            type="button"
            aria-label={visible ? t('account.hidePrivateKey') : t('account.showPrivateKey')}
            onClick={() => onVisibleChange(!visible)}
            className="absolute right-2 top-2 flex size-7 items-center justify-center rounded text-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/60"
          >
            <Icon icon={visible ? 'lucide:eye-off' : 'lucide:eye'} width={18} height={18} />
          </button>
        )}
      </div>
    </div>
  )
}
