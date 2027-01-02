import type { ReactNode } from 'react'
import { useTranslation, type Translator } from '@/i18n'
import { presentHardwareError } from '@/services/hardware/signing-error'
import { Button } from '@/popup/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/popup/components/ui/dialog'
import {
  ledgerConnectSheetCopy,
  type LedgerApprovalBlock,
  type LedgerApprovalState
} from '@/services/hardware/ledger-approval-status'

export function LedgerDeviceSheets({
  state,
  expectedApp,
  busy,
  onContinue,
  onRetry,
  onSignAgain,
  onOpenApp,
  onHandoff,
  onReject,
  error,
  openAppRejected
}: {
  readonly state: LedgerApprovalState
  readonly expectedApp: string
  readonly busy: boolean
  readonly onContinue: () => void
  readonly onRetry: () => void
  readonly onSignAgain: () => void
  readonly onOpenApp: () => void
  readonly onHandoff: () => void
  readonly onReject: () => void
  readonly error: string | null
  readonly openAppRejected: boolean
}) {
  const { t } = useTranslation()
  const sheet = state.sheet
  if (!sheet) return null
  const primary =
    sheet === 'connect'
      ? { label: t('ledgerApproval.continue'), action: onContinue }
      : sheet === 'blind-signing'
        ? { label: t('ledgerApproval.reconnect'), action: onSignAgain }
        : sheet === 'locked'
          ? { label: t('ledgerApproval.reconnect'), action: onRetry }
          : blockedPrimary(state.phase === 'blocked' ? state.block : null, expectedApp, t, {
              onOpenApp,
              onHandoff,
              onRetry
            })
  let title: string
  let description: ReactNode
  if (sheet === 'connect') {
    const connectCopy = ledgerConnectSheetCopy()
    title = t(connectCopy.title)
    description = (
      <DialogDescription asChild>
        <div className="flex flex-col gap-2">
          <p>{t(connectCopy.intro)}</p>
          <ul className="list-disc space-y-2 pl-5">
            {connectCopy.tips.map(tip => (
              <li key={tip}>{t(tip)}</li>
            ))}
            <li>
              <Button
                type="button"
                variant="link"
                className="h-auto px-0"
                onClick={onHandoff}
                disabled={busy}
              >
                {t(connectCopy.handoff)}
              </Button>
            </li>
          </ul>
        </div>
      </DialogDescription>
    )
  } else {
    const copy = sheetCopy(state, expectedApp, t)
    title = copy.title
    description = <DialogDescription>{copy.body}</DialogDescription>
  }
  return (
    <Dialog open onOpenChange={() => {}}>
      <DialogContent
        position="bottom"
        showCloseButton={false}
        overlayClassName="z-[60] bg-transparent backdrop-blur-none"
        className="z-[61]"
        onEscapeKeyDown={event => event.preventDefault()}
        onPointerDownOutside={event => event.preventDefault()}
        onInteractOutside={event => event.preventDefault()}
      >
        <DialogTitle>{title}</DialogTitle>
        {description}
        {error ? (
          <p className="text-sm text-danger" role="alert">
            {error}
          </p>
        ) : null}
        {openAppRejected &&
        !busy &&
        state.phase === 'blocked' &&
        state.block.kind === 'wrong-app' ? (
          <p className="text-sm text-danger" role="alert">
            {t('ledgerApproval.openAppRejected', {
              app: state.block.expectedApp || expectedApp
            })}
          </p>
        ) : null}
        <div className="flex flex-col gap-2">
          <Button onClick={primary.action} isLoading={busy}>
            {primary.label}
          </Button>
          <Button variant="outline" onClick={onReject}>
            {t('ledgerApproval.reject')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function sheetCopy(
  state: LedgerApprovalState,
  expectedApp: string,
  t: Translator
): { readonly title: string; readonly body: string } {
  if (state.sheet === 'locked') {
    return {
      title: t('ledgerApproval.unlockTitle'),
      body: t('ledgerApproval.unlockBody')
    }
  }
  if (state.sheet === 'blind-signing') {
    return {
      title: t('ledgerApproval.blindTitle'),
      body: t('ledgerApproval.blindBody', { app: expectedApp })
    }
  }
  return blockedCopy(state.phase === 'blocked' ? state.block : null, expectedApp, t)
}

function blockedCopy(
  block: LedgerApprovalBlock | null,
  expectedApp: string,
  t: Translator
): { readonly title: string; readonly body: string } {
  switch (block?.kind) {
    case 'wrong-app':
      return {
        title: t('ledgerApproval.openAppTitle'),
        body: t('ledgerApproval.openAppBody', { app: block.expectedApp || expectedApp })
      }
    case 'app-missing':
      return {
        title: t('ledgerApproval.installTitle', { app: block.expectedApp }),
        body: t('ledgerApproval.installBody')
      }
    case 'busy':
      return {
        title: t('ledgerApproval.busyTitle'),
        body: t('ledgerApproval.busyBody')
      }
    case 'multiple-devices':
      return {
        title: t('ledgerApproval.multipleTitle'),
        body: t('ledgerApproval.multipleBody')
      }
    case 'account-mismatch':
      return {
        title: t('ledgerApproval.mismatchTitle'),
        body: t('ledgerApproval.mismatchBody')
      }
    case 'invalid-data':
      return {
        title: t('ledgerApproval.invalidDataTitle'),
        body: t('ledgerApproval.invalidDataBody')
      }
    case 'failed':
      return {
        title: t('ledgerApproval.failedTitle'),
        body: presentHardwareError(block.message, t)
      }
    default:
      return {
        title: t('ledgerApproval.attentionTitle'),
        body: t('ledgerApproval.openAppBody', { app: expectedApp })
      }
  }
}

function blockedPrimary(
  block: LedgerApprovalBlock | null,
  expectedApp: string,
  t: Translator,
  actions: {
    readonly onOpenApp: () => void
    readonly onHandoff: () => void
    readonly onRetry: () => void
  }
): { readonly label: string; readonly action: () => void } {
  if (block?.kind === 'wrong-app') {
    return {
      label: t('ledgerApproval.openAppAction', { app: block.expectedApp || expectedApp }),
      action: actions.onOpenApp
    }
  }
  if (block?.kind === 'app-missing' || block?.kind === 'account-mismatch') {
    return { label: t('ledgerApproval.signWithLedger'), action: actions.onHandoff }
  }
  return { label: t('ledgerApproval.reconnect'), action: actions.onRetry }
}
