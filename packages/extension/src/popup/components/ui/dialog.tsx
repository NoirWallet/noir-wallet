'use client'

import * as React from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { Icon } from '@iconify/react'

import { cn } from '@/lib/utils'
import { useTranslation } from '@/i18n'

const dialogHeightClassName = 'min-h-[min(150px,80dvh)] max-h-[80dvh]'

function Dialog({ ...props }: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}

function DialogTrigger({ ...props }: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({ ...props }: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        'data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-black/70 backdrop-blur-sm',
        className
      )}
      {...props}
    />
  )
}

function DialogContent({
  className,
  overlayClassName,
  children,
  showCloseButton = true,
  closeLabel,
  onBack,
  backLabel,
  position = 'center',
  scroll = 'content',
  fixedHeight = false,
  closeDisabled = false,
  onEscapeKeyDown,
  onPointerDownOutside,
  onInteractOutside,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  overlayClassName?: string
  showCloseButton?: boolean
  closeLabel?: string
  onBack?: () => void
  backLabel?: string
  position?: 'center' | 'bottom' | 'fullscreen'
  scroll?: 'content' | 'body'
  fixedHeight?: boolean
  closeDisabled?: boolean
}) {
  const { t } = useTranslation()
  const positionClasses = {
    center:
      'top-[50%] left-[50%] translate-x-[-50%] translate-y-[-50%] data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 max-w-[calc(100%-2rem)] sm:max-w-lg rounded-lg',
    bottom:
      'bottom-0 left-0 right-0 translate-x-0 translate-y-0 data-[state=closed]:slide-out-to-bottom data-[state=open]:slide-in-from-bottom max-w-full rounded-t-2xl rounded-b-none border-t border-foreground/10 shadow-[0_-14px_36px_rgba(0,0,0,0.48)]',
    fullscreen: 'inset-0'
  }
  const closeButton = showCloseButton ? (
    <DialogPrimitive.Close
      data-slot="dialog-close"
      className="ring-offset-background focus-visible:ring-ring absolute right-4 top-4 z-10 flex size-8 shrink-0 items-center justify-center rounded-full bg-inherit text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-offset-2 focus:outline-hidden disabled:pointer-events-none disabled:opacity-40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
      disabled={closeDisabled}
      onClick={event => {
        if (closeDisabled) event.preventDefault()
      }}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        width={16}
        height={16}
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
      >
        <path d="m18 6-12 12M6 6l12 12" />
      </svg>
      <span className="sr-only">{closeLabel ?? t('common.close')}</span>
    </DialogPrimitive.Close>
  ) : null
  const backButton = onBack ? (
    <button
      type="button"
      data-slot="dialog-back"
      className="ring-offset-background focus-visible:ring-ring absolute left-2 top-2.5 z-10 flex size-8 shrink-0 items-center justify-center rounded-full bg-inherit text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-offset-2 focus:outline-hidden disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
      onClick={onBack}
    >
      <Icon icon="lucide:chevron-left" aria-hidden="true" />
      <span className="sr-only">{backLabel ?? t('common.back')}</span>
    </button>
  ) : null

  return (
    <DialogPortal data-slot="dialog-portal">
      <DialogOverlay className={overlayClassName} />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          'bg-background data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed z-50 w-full shadow-lg duration-200 outline-none [&>*]:min-w-0',
          'flex flex-col gap-4 overflow-hidden px-5 py-6',
          positionClasses[position],
          className,
          position !== 'fullscreen' && dialogHeightClassName,
          position !== 'fullscreen' && fixedHeight && 'h-[80dvh]'
        )}
        onEscapeKeyDown={event => {
          if (closeDisabled) event.preventDefault()
          onEscapeKeyDown?.(event)
        }}
        onPointerDownOutside={event => {
          if (closeDisabled) event.preventDefault()
          onPointerDownOutside?.(event)
        }}
        onInteractOutside={event => {
          if (closeDisabled) event.preventDefault()
          onInteractOutside?.(event)
        }}
        {...props}
      >
        <div
          data-slot="dialog-scroll"
          className={cn(
            'min-h-0 flex-1 gap-[inherit] [&>*]:min-w-0',
            scroll === 'body'
              ? 'flex flex-col overflow-hidden'
              : 'grid content-start overflow-y-auto overscroll-contain px-1'
          )}
        >
          {children}
        </div>
        {backButton}
        {closeButton}
      </DialogPrimitive.Content>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-header"
      className={cn('flex flex-col gap-2 text-center sm:text-left', className)}
      {...props}
    />
  )
}

function DialogFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        'grid w-full shrink-0 auto-cols-fr grid-flow-col gap-2 [&>button]:h-11 [&>button]:min-w-0 [&>button]:whitespace-normal [&>button]:leading-tight',
        className
      )}
      {...props}
    />
  )
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn('text-lg leading-none font-semibold', className)}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn('text-muted-foreground text-sm', className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger
}
