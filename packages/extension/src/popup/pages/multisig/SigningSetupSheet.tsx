import { Icon } from '@iconify/react'
import { Button } from '@/popup/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/popup/components/ui/dialog'
import { DeviceCard } from '@/popup/components/multisig/DeviceCard'
import { SegmentedToggle } from '@/popup/components/multisig/SegmentedToggle'
import type { DeviceSlot, MultisigGroupRecord, MultisigTransportKind } from '@/core/multisig/types'

const SIGNING_TRANSPORT_OPTIONS: { value: MultisigTransportKind; label: string }[] = [
  { value: 'ble', label: 'Bluetooth' },
  { value: 'qr', label: 'QR code' }
]

interface SigningSetupSheetProps {
  open: boolean
  group: MultisigGroupRecord
  selectedSlots: readonly number[] | null
  transport: MultisigTransportKind
  onSelectPhone: (slot: DeviceSlot) => void
  onSelectTransport: (transport: MultisigTransportKind) => void
  onClose: () => void
}

/** Chooses who signs a transfer and how the phones are reached, before the review is prepared. */
export function SigningSetupSheet({
  open,
  group,
  selectedSlots,
  transport,
  onSelectPhone,
  onSelectTransport,
  onClose
}: SigningSetupSheetProps) {
  const canChoosePhone = group.threshold === '2-of-3'
  return (
    <Dialog open={open} onOpenChange={next => !next && onClose()}>
      <DialogContent position="bottom" showCloseButton={false} className="gap-5 px-5 pb-5 pt-6">
        <div className="space-y-1">
          <DialogTitle className="text-base font-semibold">
            Signers · {group.threshold.replace('-of-', ' of ')}
          </DialogTitle>
          <DialogDescription className="text-xs text-muted">
            {canChoosePhone
              ? 'Choose the phone that signs this transfer with Noir Wallet.'
              : 'Every device signs this transfer.'}
          </DialogDescription>
        </div>
        <div className="space-y-2" role="group" aria-label="Signing devices">
          {group.devices.map(device => {
            const isSelected = selectedSlots?.includes(device.slot - 1) ?? device.slot === 1
            const canChoose = canChoosePhone && device.slot !== 1
            return (
              <DeviceCard
                key={device.slot}
                slot={device.slot}
                role={device.role}
                title={device.name}
                subtitle={device.model}
                status="empty"
                highlighted={isSelected}
                onClick={canChoose ? () => onSelectPhone(device.slot) : undefined}
                trailing={
                  canChoose ? (
                    <span className={isSelected ? 'text-primary' : 'text-muted'}>
                      <Icon
                        icon={isSelected ? 'lucide:circle-dot' : 'lucide:circle'}
                        aria-hidden="true"
                      />
                      <span className="sr-only">
                        {isSelected ? 'Selected signer' : 'Choose signer'}
                      </span>
                    </span>
                  ) : (
                    <Icon
                      icon="lucide:check"
                      className="text-primary"
                      aria-label="Required signer"
                    />
                  )
                }
              />
            )
          })}
        </div>
        <div className="space-y-2" role="group" aria-labelledby="multisig-signing-method">
          <h3 id="multisig-signing-method" className="text-sm font-medium">
            Signing method
          </h3>
          <SegmentedToggle
            options={SIGNING_TRANSPORT_OPTIONS}
            value={transport}
            onChange={onSelectTransport}
          />
        </div>
        <Button size="wallet" className="h-[45px] w-full" onClick={onClose}>
          Done
        </Button>
      </DialogContent>
    </Dialog>
  )
}
