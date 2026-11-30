import { useMemo, useState } from 'react'
import { Icon } from '@iconify/react'
import { UrScanDecoder } from '@/lib/ur-scan-decoder'
import type { SigningScanOutcome } from '@/popup/multisig/signing-transport'
import type { UR } from '@ngraveio/bc-ur'
import { Button } from '@/popup/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/popup/components/ui/dialog'
import { QRScanner } from '@/popup/components/hardware/QRScanner'
import { EncoderAnimatedQR } from '@/popup/components/hardware/AnimatedQR'
import { createEnvelopesUREncoder } from '@/lib/multisig-ur'
import type { MultisigEnvelope } from '@/core/multisig/messages'

const QR_SIZE = 240

/** The code exchange of a QR signing session: show the extension's code, then scan the reply. */
export function QrExchangeSheet({
  open,
  phoneNames,
  outbound,
  isScanning,
  scanCount,
  onToggleScan,
  onScan,
  onClose
}: {
  open: boolean
  phoneNames: string
  outbound: readonly MultisigEnvelope[]
  isScanning: boolean
  scanCount: number
  onToggleScan: () => void
  onScan: (ur: UR) => Promise<SigningScanOutcome>
  onClose: () => void
}) {
  const [decoder] = useState(() => new UrScanDecoder())
  const encoder = useMemo(
    () => (outbound.length ? createEnvelopesUREncoder(outbound) : null),
    [outbound]
  )
  return (
    <Dialog open={open} onOpenChange={next => !next && onClose()}>
      <DialogContent
        position="bottom"
        showCloseButton={false}
        // The camera or a code in mid-scan must survive a stray tap on the overlay.
        onInteractOutside={event => event.preventDefault()}
        className="gap-4 px-5 pb-5 pt-6"
      >
        <div className="space-y-1 text-center">
          <DialogTitle className="text-base font-semibold">
            {isScanning ? 'Scan the phone’s response' : 'Scan with your phone'}
          </DialogTitle>
          <DialogDescription className="text-sm text-muted">
            {isScanning
              ? `Hold the code shown on ${phoneNames} up to the camera.`
              : `Open the Guardians app on ${phoneNames} and scan this code.`}
          </DialogDescription>
        </div>
        <div className="flex justify-center">
          {isScanning ? (
            <QRScanner
              key={scanCount}
              decoder={decoder}
              onScan={async ur => {
                const outcome = await onScan(ur).catch(() => 'ignored')
                if (outcome === 'ignored') decoder.allowRetry(ur)
              }}
              className="w-full max-w-[320px]"
            />
          ) : (
            // A white quiet zone around the code is what phone cameras need to read it.
            <div className="rounded-2xl bg-white p-2">
              {encoder ? (
                <EncoderAnimatedQR
                  key={outbound.map(envelope => envelope.sequence).join('-')}
                  encoder={encoder}
                  size={QR_SIZE}
                />
              ) : (
                <div
                  role="status"
                  aria-label="Waiting for the next code"
                  className="flex items-center justify-center"
                  style={{ width: QR_SIZE, height: QR_SIZE }}
                >
                  <Icon
                    icon="lucide:loader-2"
                    width={32}
                    height={32}
                    className="animate-spin text-primary motion-reduce:animate-none"
                  />
                </div>
              )}
            </div>
          )}
        </div>
        <div className="space-y-1">
          <Button size="wallet" className="h-[45px] w-full" onClick={onToggleScan}>
            <Icon icon={isScanning ? 'lucide:qr-code' : 'lucide:scan'} aria-hidden="true" />
            {isScanning ? 'Show code' : 'Scan phone response'}
          </Button>
          <Button variant="ghost" className="h-[45px] w-full" onClick={onClose}>
            Close
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
