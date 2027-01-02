import { useTranslation } from '@/i18n'
import { useEffect, useRef, useState } from 'react'
import { Icon } from '@iconify/react'
import {
  HARDWARE_CONNECT_OPTIONS,
  type HardwareConnectVendor
} from '@/lib/hardware-connect-options'
import { DialogHeader, DialogTitle } from '../ui/dialog'
import { HardwareWalletLogo } from '../hardware/HardwareWalletLogo'
import { WalletOptionButton } from './WalletOptionButton'
import { WALLET_OPTION_ICONS } from '@/popup/assets/wallet-option-icons'

export type AddWalletAction = 'import' | 'private-key' | 'create' | HardwareConnectVendor

export function AddWalletContent({ onSelect }: { onSelect: (action: AddWalletAction) => void }) {
  const { t } = useTranslation()
  const [step, setStep] = useState<'wallet' | 'hardware'>('wallet')
  const headingRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    headingRef.current?.focus()
  }, [step])

  return (
    <>
      <DialogHeader className="relative flex min-h-6 shrink-0 flex-row items-center justify-start pr-8 text-left">
        {step !== 'wallet' && (
          <button
            type="button"
            aria-label={t('account.backToAddWallet')}
            onClick={() => setStep('wallet')}
            className="mr-2 flex size-6 shrink-0 items-center justify-center rounded text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          >
            <Icon icon={WALLET_OPTION_ICONS.back} width={18} height={18} aria-hidden="true" />
          </button>
        )}
        <DialogTitle
          ref={headingRef}
          tabIndex={-1}
          className="text-left text-base font-medium leading-6 outline-none"
        >
          {step === 'hardware' ? t('onboarding.connectHardwareWallet') : t('account.addWallet')}
        </DialogTitle>
      </DialogHeader>
      <div className="min-h-0 space-y-3.5 overflow-y-auto">
        {step === 'wallet' && (
          <>
            <WalletOptionButton
              label={t('account.createNewWallet')}
              description={t('account.createPhraseWallet')}
              icon={WALLET_OPTION_ICONS.create}
              onClick={() => onSelect('create')}
            />
            <WalletOptionButton
              label={t('onboarding.importPhrase')}
              description={t('account.importAccounts')}
              icon={WALLET_OPTION_ICONS.phrase}
              onClick={() => onSelect('import')}
            />
            <WalletOptionButton
              label={t('account.importPrivateKey')}
              description={t('account.importSingleChain')}
              icon={WALLET_OPTION_ICONS.key}
              onClick={() => onSelect('private-key')}
            />
            <WalletOptionButton
              label={t('account.connectHardware')}
              description={t('account.connectionMethods')}
              icon={WALLET_OPTION_ICONS.hardware}
              onClick={() => setStep('hardware')}
            />
          </>
        )}
        {step === 'hardware' &&
          HARDWARE_CONNECT_OPTIONS.map(device => (
            <WalletOptionButton
              key={device.vendor}
              label={device.name}
              icon={<HardwareWalletLogo vendor={device.vendor} />}
              onClick={() => onSelect(device.vendor)}
            />
          ))}
      </div>
    </>
  )
}
