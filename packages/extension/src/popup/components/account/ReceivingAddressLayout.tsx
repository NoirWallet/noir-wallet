import { useTranslation } from '@/i18n'
import type { ReactNode } from 'react'
import { Icon } from '@iconify/react'
import { QRCodeSVG } from 'qrcode.react'
import { cn } from '@/lib/utils'

interface ReceivingAddressLayoutProps {
  readonly onClose?: () => void
  readonly sheet?: boolean
  readonly closeLabel?: string
  readonly title?: string
  readonly identity?: ReactNode
  readonly headerAction?: ReactNode
  readonly beforeQr?: ReactNode
  readonly qrValue?: string
  readonly qrLabel?: string
  readonly qrSize?: number
  readonly qrClassName?: string
  readonly warning?: ReactNode
  readonly children?: ReactNode
  readonly footer?: ReactNode
}

export function ReceivingAddressLayout({
  onClose,
  sheet = false,
  closeLabel,
  title,
  identity,
  headerAction,
  beforeQr,
  qrValue,
  qrLabel,
  qrSize = 208,
  qrClassName,
  warning,
  children,
  footer
}: ReceivingAddressLayoutProps) {
  const { t } = useTranslation()
  const displayTitle = title ?? t('account.receivingTitle')
  return (
    <div
      role="region"
      aria-label={displayTitle}
      className="flex min-h-0 w-full flex-1 flex-col bg-background text-foreground"
    >
      {onClose && (
        <header className="relative flex h-14 shrink-0 items-center justify-center px-12">
          <button
            type="button"
            onClick={onClose}
            aria-label={closeLabel ?? t('portfolio.closeReceivingAddress')}
            className="wallet-interactive absolute left-3 flex size-8 items-center justify-center rounded-lg text-foreground hover:bg-accent active:brightness-90 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2"
          >
            <Icon icon="lucide:x" width={20} height={20} />
          </button>
          <h1 className="truncate text-lg font-medium leading-[23px]">{displayTitle}</h1>
          {headerAction && <div className="absolute right-3">{headerAction}</div>}
        </header>
      )}
      <div
        className={
          onClose || sheet ? 'min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-5' : 'pb-5'
        }
      >
        <div className="mx-auto flex w-full max-w-[440px] flex-col items-center">
          {identity && (
            <div
              className={cn(
                'flex w-full items-center justify-center',
                sheet ? 'mt-5 px-8' : 'mt-6'
              )}
            >
              {identity}
            </div>
          )}
          {beforeQr && <div className={cn('w-full', sheet ? 'mt-4' : 'mt-5')}>{beforeQr}</div>}
          {qrValue && (
            <div
              className={cn(
                'mt-6 rounded-lg bg-white p-3',
                sheet && 'mt-3 rounded-xl p-4',
                qrClassName
              )}
            >
              <QRCodeSVG
                value={qrValue}
                size={qrSize}
                level="M"
                includeMargin={false}
                aria-label={qrLabel ?? t('account.receivingQr')}
              />
            </div>
          )}
          {warning && <div className="mt-4 w-full text-sm leading-5 text-warning">{warning}</div>}
          {children}
        </div>
      </div>
      {footer && <div className="shrink-0 px-4 pb-4">{footer}</div>}
    </div>
  )
}
