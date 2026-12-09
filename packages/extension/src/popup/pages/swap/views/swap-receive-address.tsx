import type { NearIntentsToken } from '@/services/clients/near-intents/types'
import { formatChainName } from '@/lib/format'
import { SendRecipientInputCard } from '@/popup/components/transaction/SendInputCards'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { Button } from '@/popup/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/popup/components/ui/dialog'
import { Skeleton } from '@/popup/components/ui/skeleton'

function ReceiveAddressSkeleton() {
  return (
    <div role="status" aria-label="Loading receive address">
      <Skeleton className="mb-2 h-3.5 w-24" />
      <div className="flex h-[46px] items-center gap-3 rounded-lg bg-card px-3">
        <Skeleton className="size-6 shrink-0 rounded-lg" />
        <Skeleton className="h-3.5 w-36" />
        <Skeleton className="ml-auto h-3 w-12 bg-white/[0.05]" />
      </div>
    </div>
  )
}

export function SwapReceiveAddress({
  tokenOut,
  requiresRecipientAddress,
  destinationAddress,
  destinationAssetsLoading,
  recipientError,
  recipientErrorId,
  recipientSelectorOpen,
  hideReceiveAddress = false,
  hasDestinationAccountSelector = false,
  onRecipientSelectorOpenChange,
  onRecipientAddressChange,
  onSelectRecipientFromWallet
}: {
  readonly tokenOut: NearIntentsToken | null
  readonly requiresRecipientAddress: boolean
  readonly destinationAddress?: string
  readonly destinationAssetsLoading: boolean
  readonly recipientError?: string | null
  readonly recipientErrorId: string
  readonly recipientSelectorOpen: boolean
  readonly hideReceiveAddress?: boolean
  readonly hasDestinationAccountSelector?: boolean
  readonly onRecipientSelectorOpenChange: (open: boolean) => void
  readonly onRecipientAddressChange: (value: string) => void
  readonly onSelectRecipientFromWallet?: () => void
}) {
  const showInlineAddress =
    !hideReceiveAddress &&
    Boolean(tokenOut) &&
    (requiresRecipientAddress || Boolean(recipientError))

  return (
    <>
      {showInlineAddress && tokenOut && (
        <div className="mt-2">
          {destinationAssetsLoading ? (
            <ReceiveAddressSkeleton />
          ) : (
            <div>
              <SendRecipientInputCard
                id="swap-recipient-inline"
                label="Receive at"
                variant="filled"
                value={destinationAddress ?? ''}
                placeholder={`${formatChainName(tokenOut.blockchain)} address`}
                onChange={onRecipientAddressChange}
                onSelectRecipient={onSelectRecipientFromWallet}
                invalid={Boolean(recipientError)}
                describedBy={
                  recipientError && !recipientSelectorOpen ? recipientErrorId : undefined
                }
              />
            </div>
          )}
        </div>
      )}

      <Dialog
        open={recipientSelectorOpen && !hideReceiveAddress && !hasDestinationAccountSelector}
        onOpenChange={onRecipientSelectorOpenChange}
      >
        <DialogContent position="bottom" scroll="body" className="gap-0 p-0" showCloseButton>
          <DialogHeader className="shrink-0 px-5 pb-4 pt-5 text-left">
            <DialogTitle className="text-sm">Receive at</DialogTitle>
          </DialogHeader>
          {tokenOut && (
            <div className="min-h-0 overflow-y-auto px-5">
              <SendRecipientInputCard
                id="swap-recipient"
                label="Address"
                variant="filled"
                value={destinationAddress ?? ''}
                placeholder={`${formatChainName(tokenOut.blockchain)} address`}
                onChange={onRecipientAddressChange}
                autoFocus
                onSelectRecipient={
                  onSelectRecipientFromWallet
                    ? () => {
                        onRecipientSelectorOpenChange(false)
                        window.requestAnimationFrame(() => onSelectRecipientFromWallet())
                      }
                    : undefined
                }
                invalid={Boolean(recipientError)}
                describedBy={recipientError ? recipientErrorId : undefined}
              />
              {recipientError && (
                <TransactionNotice
                  id={recipientErrorId}
                  message={recipientError}
                  className="mt-2"
                />
              )}
            </div>
          )}
          <DialogFooter className="p-5">
            <Button type="button" onClick={() => onRecipientSelectorOpenChange(false)}>
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
