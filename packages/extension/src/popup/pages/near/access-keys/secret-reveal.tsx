import { Icon } from '@iconify/react'
import nearSecretWarningIcon from '@/images/near-secret-warning.svg'
import { useTranslation } from '@/i18n'
import { cn } from '@/lib/utils'

export function SecretReveal({
  kind,
  privateKey,
  words,
  visible,
  onVisible,
  onCopy
}: {
  readonly kind: 'private-key' | 'phrase'
  readonly privateKey: string | null
  readonly words: readonly string[] | null
  readonly visible: boolean
  readonly onVisible: (visible: boolean) => void
  readonly onCopy: () => void
}) {
  const { t } = useTranslation()
  return (
    <div className="flex min-h-0 flex-auto flex-col">
      <div className="mt-[31px] flex items-start gap-2 rounded-[10px] border border-[#febc504d] bg-[#febc500d] px-3 py-2.5">
        <img
          src={nearSecretWarningIcon}
          alt=""
          width={14}
          height={14}
          className="mt-0.5 shrink-0"
        />
        <p className="text-sm leading-[1.2] text-warning">
          {t(
            kind === 'private-key'
              ? 'nearAccessKey.privateKeyWarning'
              : 'nearAccessKey.phraseWarning'
          )}
        </p>
      </div>
      <div
        className={cn('relative mt-4 min-h-0 flex-auto', visible && 'cursor-pointer')}
        tabIndex={visible ? 0 : undefined}
        aria-label={visible ? t('nearAccessKey.hideSecret') : undefined}
        onClick={() => {
          if (!visible || window.getSelection()?.isCollapsed === false) return
          onVisible(false)
        }}
        onKeyDown={event => {
          if (!visible || (event.key !== 'Enter' && event.key !== ' ')) return
          event.preventDefault()
          onVisible(false)
        }}
      >
        {privateKey ? (
          <div className="max-h-[calc(100dvh-300px)] min-h-[106px] overflow-y-auto overscroll-contain rounded-lg bg-[#16161b]">
            <p
              aria-hidden={visible ? undefined : true}
              className={cn(
                'break-all px-3 py-3 text-sm leading-[1.5] text-white',
                !visible && 'select-none blur-[5px]'
              )}
            >
              {privateKey}
            </p>
          </div>
        ) : (
          // A 12-word grid fits the 600px popup; longer phrases scroll inside the grid.
          <div
            aria-hidden={visible ? undefined : true}
            className="grid max-h-[calc(100dvh-300px)] grid-cols-2 content-start gap-x-[13px] gap-y-2.5 overflow-y-auto overscroll-contain"
          >
            {(words ?? []).map((word, index) => (
              <div
                key={index}
                className="flex h-10 items-center overflow-hidden rounded-lg bg-[#16161b] px-4"
              >
                <span
                  className={cn(
                    'w-6 shrink-0 text-sm text-wallet-secondary',
                    !visible && 'select-none blur-[5px]'
                  )}
                >
                  {index + 1}
                </span>
                <span
                  className={cn(
                    'min-w-0 text-base font-medium text-white',
                    !visible && 'select-none blur-[5px]'
                  )}
                >
                  {word}
                </span>
              </div>
            ))}
          </div>
        )}
        {visible ? null : (
          <button
            type="button"
            className="absolute top-1/2 left-1/2 z-10 -translate-x-1/2 -translate-y-1/2 focus-visible:outline-2 focus-visible:outline-ring"
            aria-label={t('nearAccessKey.revealSecret')}
            onClick={() => onVisible(true)}
          >
            <Icon icon="lucide:eye-off" width={26} height={26} className="text-white" />
          </button>
        )}
      </div>
      <button
        type="button"
        className="wallet-interactive mt-[17px] inline-flex h-[35px] w-[82px] shrink-0 items-center justify-center gap-1.5 self-end rounded-[6px] bg-wallet-selected text-sm font-medium text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        onClick={onCopy}
      >
        <Icon icon="lucide:copy" width={14} height={14} className="shrink-0" />
        {t('nearAccessKey.copy')}
      </button>
    </div>
  )
}
