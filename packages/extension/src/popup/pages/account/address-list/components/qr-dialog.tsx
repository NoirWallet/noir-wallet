import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { AccountAvatar } from '@/popup/components/account/AccountAvatar'
import { ChainIcon } from '@/popup/components/common/ChainIcon'
import { CopyFeedbackIcon } from '@/popup/components/common/CopyToast'
import { ReceivingAddressLayout } from '@/popup/components/account/ReceivingAddressLayout'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { Button } from '@/popup/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/popup/components/ui/dialog'
import {
  useZcashFundingLabels,
  ZcashFundingBadge
} from '@/popup/components/zcash/ZcashFundingBadge'
import {
  accountNetworkAddressLabel,
  accountNetworkIconChain,
  accountNetworkLabel
} from '@/services/account/account-network-presentation'
import type { AccountNetworksView } from '@/services/account/account-networks-client'
import { getAccountDisplayName } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useWalletStore } from '@/store/wallet-store'
import type { AccountNetworkAddressView } from '@/services/account/account-networks-client'
import { isQuantumSafeQr, qrDialogOpen, type AddressQrTarget } from '../utils/qr'

export function QrDialog({
  walletId,
  accountId,
  catalogAccount,
  qrTarget,
  bonsai,
  preferredReceiveScheme,
  copied,
  onClose,
  onCopy
}: {
  readonly walletId: string
  readonly accountId: string
  readonly catalogAccount: AccountNetworksView | null
  readonly qrTarget: AddressQrTarget | null
  readonly bonsai: string | undefined
  readonly preferredReceiveScheme: AccountNetworkAddressView['scheme'] | undefined
  readonly copied: boolean
  readonly onClose: () => void
  readonly onCopy: (target: AddressQrTarget) => void
}) {
  const { t } = useTranslation()
  const labels = useZcashFundingLabels()
  const accountDisplayNames = useWalletStore(state => state.accountDisplayNames)
  const quantumSafeQr = isQuantumSafeQr(qrTarget)
  const qrTitle = t(
    qrTarget?.confidential ? 'portfolio.incognitoAddress' : 'portfolio.receivingAddress'
  )

  return (
    <Dialog
      open={qrDialogOpen(qrTarget, bonsai)}
      onOpenChange={open => {
        if (!open) onClose()
      }}
    >
      <DialogContent
        position="bottom"
        showCloseButton={quantumSafeQr}
        scroll="body"
        className={cn('gap-0 p-0', quantumSafeQr && 'home-wallet-sheet bg-background')}
      >
        {qrTarget && (
          <>
            <DialogTitle className="sr-only">{qrTitle}</DialogTitle>
            <ReceivingAddressLayout
              title={qrTitle}
              closeLabel={t('portfolio.closeReceivingAddress')}
              sheet={quantumSafeQr}
              onClose={quantumSafeQr ? undefined : onClose}
              qrValue={qrTarget.address.value}
              qrSize={quantumSafeQr ? 164 : undefined}
              qrLabel={t('portfolio.namedAddressQr', {
                name: qrTarget.displayName ?? qrTarget.network.chain.displayName
              })}
              identity={
                <div className={cn('flex min-w-0 items-center', quantumSafeQr ? 'gap-2' : 'gap-3')}>
                  <AccountAvatar
                    walletId={walletId}
                    className={cn(
                      'shrink-0 rounded-full object-cover',
                      quantumSafeQr ? 'size-9' : 'size-10'
                    )}
                  />
                  <div className="min-w-0">
                    <p
                      className={cn(
                        'truncate font-medium',
                        quantumSafeQr ? 'text-sm' : 'text-base'
                      )}
                    >
                      {catalogAccount
                        ? getAccountDisplayName(
                            walletId,
                            accountId,
                            catalogAccount.accountDisplayName,
                            accountDisplayNames
                          )
                        : t('portfolio.account')}
                    </p>
                    <p
                      className={cn(
                        'flex items-center gap-1.5 text-muted',
                        quantumSafeQr ? 'text-xs' : 'text-sm'
                      )}
                    >
                      <ChainIcon
                        chain={accountNetworkIconChain(qrTarget.network)}
                        width={16}
                        height={16}
                        className="size-4 rounded-sm"
                      />
                      <span className="truncate">
                        {qrTarget.displayName ?? accountNetworkLabel(qrTarget.network)}
                      </span>
                    </p>
                  </div>
                </div>
              }
              beforeQr={
                quantumSafeQr && (
                  <div className="flex justify-center">
                    <ZcashFundingBadge address={qrTarget.address.value} showIcon />
                  </div>
                )
              }
              warning={
                quantumSafeQr ? undefined : qrTarget.confidential ||
                  qrTarget.address.privacy === 'transparent' ? (
                  <DialogDescription asChild>
                    <TransactionNotice
                      tone="warning"
                      message={
                        qrTarget.confidential
                          ? t('portfolio.incognitoAddressWarning')
                          : t('portfolio.publicAddressWarning')
                      }
                    />
                  </DialogDescription>
                ) : (
                  <DialogDescription className="sr-only">
                    {t('portfolio.scanToReceive')}
                  </DialogDescription>
                )
              }
            >
              {quantumSafeQr ? (
                <DialogDescription className="mt-4 text-center text-sm leading-[18px] text-muted">
                  {t(
                    preferredReceiveScheme !== 'zcash-transparent-p2pkh'
                      ? 'portfolio.defaultQuantumSafeAddressDescription'
                      : 'portfolio.quantumSafeAddressDescription'
                  )}
                </DialogDescription>
              ) : (
                <h2 className="mt-5 text-center text-xl font-medium leading-7">
                  {t('portfolio.typedAddress', {
                    network: qrTarget.displayName ?? accountNetworkLabel(qrTarget.network),
                    type: qrTarget.confidential
                      ? 'Incognito'
                      : qrTarget.network.chain.family === 'evm'
                        ? t('portfolio.addressModePublic')
                        : accountNetworkAddressLabel(qrTarget.network, qrTarget.address, labels)
                  })}
                </h2>
              )}
              <div
                className={cn(
                  'flex w-full min-w-0 items-center gap-3 rounded-lg border border-white/10 px-3',
                  quantumSafeQr ? 'mt-3 bg-foreground/5 py-2.5' : 'mt-4 bg-wallet-surface py-3'
                )}
              >
                <p
                  className={cn(
                    'min-w-0 flex-1 break-all font-mono text-xs text-foreground',
                    quantumSafeQr ? 'leading-[18px]' : 'max-h-24 overflow-y-auto leading-5'
                  )}
                  title={qrTarget.address.value}
                >
                  {qrTarget.address.value}
                </p>
                <Button
                  type="button"
                  variant="secondary"
                  className={cn(
                    'shrink-0 px-3',
                    quantumSafeQr ? 'h-9 bg-wallet-selected hover:bg-wallet-selected/80' : 'h-10'
                  )}
                  onClick={() => onCopy(qrTarget)}
                >
                  <CopyFeedbackIcon copied={copied} width={17} height={17} />
                  {t(copied ? 'portfolio.copied' : 'common.copy')}
                </Button>
              </div>
              {quantumSafeQr && (
                <TransactionNotice
                  tone="warning"
                  className="mt-3 w-full px-2.5 py-3 text-sm leading-[18px]"
                  message={
                    <div className="flex gap-2">
                      <Icon
                        icon="lucide:info"
                        width={14}
                        className="mt-1 shrink-0"
                        aria-hidden="true"
                      />
                      <span>
                        {t('portfolio.quantumSafeReceiveWarning', {
                          source: labels.transparent
                        })}
                      </span>
                    </div>
                  }
                />
              )}
            </ReceivingAddressLayout>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
