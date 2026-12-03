import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Icon } from '@iconify/react'
import { isMultisigUiEnabled } from '@/core/multisig/multisig-runtime-policy'
import { getMultisigSendErrorMessage, MultisigSendError } from '@/core/multisig/send-errors'
import { getZcashChainId } from '@/core/chains/registry'
import { TimeoutError, withTimeout } from '@/lib/async-utils'
import { cn } from '@/lib/utils'
import { useWalletStore } from '@/store/wallet-store'
import { useAccountDataStore } from '@/store/account-data-store'
import { useMultisigGroup, useMultisigGroupStore } from '@/popup/multisig/group-store'
import { useLocation } from '@/popup/provider/Router'
import { openModal } from '@/popup/provider/ModalManager'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { InlineError } from '@/popup/components/common/InlineError'
import { Button } from '@/popup/components/ui/button'
import { FlowButton } from '@/popup/components/multisig/FlowButton'
import { MultisigBadge } from '@/popup/components/multisig/MultisigBadge'
import {
  SendFormActions,
  SendFormView,
  SendRouteInfoCard
} from '@/popup/components/transaction/SendInputCards'
import { RecipientSelector } from '@/popup/components/transaction/RecipientSelector'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { formatSendFiatValue } from '@/popup/services/send-transfer-model'
import {
  authorityFromReview,
  cancelMultisigSend,
  prepareMultisigSend
} from '@/popup/services/multisig-send-client'
import {
  getMultisigSendSlots,
  getUnresolvedMultisigTransactions,
  isMultisigSendRecipient,
  parseMultisigSendAmount,
  parseMultisigSendScope,
  resolveMultisigSendContext
} from './send-model'
import type { MultisigSendContext } from './send-model'
import type { DeviceSlot, MultisigTransportKind } from '@/core/multisig/types'
import type { VaultSendReview } from '@/core/multisig/send-rpc'
import { SendReview } from './SendReview'
import { SendSigning } from './SendSigning'
import { SendPendingTransactions } from './SendPendingTransactions'
import { SigningSetupSheet } from './SigningSetupSheet'
import { useMultisigSendTransactions } from './useMultisigSendTransactions'

const TRANSPORT_LABELS: Record<MultisigTransportKind, string> = {
  ble: 'Bluetooth',
  qr: 'QR code'
}

interface PreparedTransfer {
  review: VaultSendReview
  // The Background binds the signing session to this transport, so it travels with the review.
  transport: MultisigTransportKind
}

function SendLayout({ children, footer }: { children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="page-container page-container--tab">
      <PageHeader title="Send" showBack onBack={() => window.close()} />
      <div className="page-content">{children}</div>
      {footer && <div className="page-footer">{footer}</div>}
    </div>
  )
}

/** Public form state is tied to one active independent account, never to the creation session. */
export function SendPage() {
  const { search } = useLocation()
  const scope = useMemo(() => parseMultisigSendScope(search), [search])
  const group = useMultisigGroup(scope)
  const isLoaded = useMultisigGroupStore(state => state.loaded)
  const [hasLoadFailed, setHasLoadFailed] = useState(false)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const wallet = useWalletStore()
  useEffect(() => {
    if (!isMultisigUiEnabled() || isLoaded) return
    let isDisposed = false
    setHasLoadFailed(false)
    void useMultisigGroupStore
      .getState()
      .load()
      .catch(() => {
        if (!isDisposed) setHasLoadFailed(true)
      })
    return () => {
      isDisposed = true
    }
  }, [isLoaded, loadAttempt])
  const context = isMultisigUiEnabled()
    ? resolveMultisigSendContext(
        scope,
        {
          network: wallet.currentNetwork,
          walletId: wallet.currentWalletId,
          accountId: wallet.currentAccountId,
          source: wallet.getCurrentAccount()?.source
        },
        group
      )
    : null
  if (!context) {
    return (
      <SendLayout
        footer={
          <FlowButton variant="outline" onClick={() => window.close()}>
            Close
          </FlowButton>
        }
      >
        {hasLoadFailed ? (
          <InlineError
            message="Unable to load this multisig account."
            onRetry={() => setLoadAttempt(value => value + 1)}
          />
        ) : !isLoaded && isMultisigUiEnabled() ? (
          <div role="status" className="flex items-center justify-center gap-2 text-sm text-muted">
            <Icon icon="lucide:loader-2" className="animate-spin motion-reduce:animate-none" />
            Loading multisig account…
          </div>
        ) : !isMultisigUiEnabled() ? (
          <InlineError message="Multisig sending is not enabled in this build." />
        ) : (
          <InlineError message="This multisig account is unavailable or the active account or network has changed. Open Send again from the account you want to use." />
        )}
      </SendLayout>
    )
  }
  // Replacing the active scope or roster unmounts the entire draft, including pending work.
  return <MultisigSendForm key={JSON.stringify(context)} context={context} />
}

function MultisigSendForm({ context }: { context: MultisigSendContext }) {
  const { scope, group } = context
  const contextKey = JSON.stringify(context)
  const balance = useAccountDataStore(state => state.getCurrentBalance())
  const priceUsd = useWalletStore(state => state.zecPrice)
  const transactionHistory = useMultisigSendTransactions(scope)
  const unresolvedTransactions = getUnresolvedMultisigTransactions(transactionHistory.transactions)
  const [recipient, setRecipient] = useState('')
  const [amount, setAmount] = useState('')
  const [memo, setMemo] = useState('')
  // The review names the signing phone, so a two-of-three draft starts from the first guardian.
  const [selectedPhone, setSelectedPhone] = useState<DeviceSlot | null>(
    () => group.devices.find(device => device.role === 'guardian')?.slot ?? null
  )
  const [isSetupOpen, setIsSetupOpen] = useState(false)
  const [isMemoOpen, setIsMemoOpen] = useState(false)
  const account = useWalletStore(state => state.getCurrentAccount())
  // Signing does not depend on how the group was created; that transport is only the default.
  const [signingTransport, setSigningTransport] = useState<MultisigTransportKind>(
    group.transportKind
  )
  const [isPreparing, setIsPreparing] = useState(false)
  const [isCancelling, setIsCancelling] = useState(false)
  const [feedback, setFeedback] = useState<string | null>(null)
  const [prepared, setPrepared] = useState<PreparedTransfer | null>(null)
  const [isApproved, setIsApproved] = useState(false)
  const [isInvalidated, setIsInvalidated] = useState(false)
  const invalidated = useRef(false)
  const attempt = useRef<AbortController | null>(null)
  const activeReview = useRef<VaultSendReview | null>(null)
  const closeReview = useCallback(() => {
    const current = activeReview.current
    if (current) void cancelMultisigSend(authorityFromReview(current)).catch(() => {})
    activeReview.current = null
  }, [])
  useEffect(() => {
    const invalidateChangedContext = () => {
      const active = useWalletStore.getState()
      const current = resolveMultisigSendContext(
        scope,
        {
          network: active.currentNetwork,
          walletId: active.currentWalletId,
          accountId: active.currentAccountId,
          source: active.getCurrentAccount()?.source
        },
        useMultisigGroupStore.getState().getGroup(scope)
      )
      if (!current || JSON.stringify(current) !== contextKey) {
        // Observe even a switch away and back inside one React render batch.
        invalidated.current = true
        attempt.current?.abort()
        closeReview()
        setIsInvalidated(true)
      }
    }
    const unsubscribeWallet = useWalletStore.subscribe(invalidateChangedContext)
    const unsubscribeGroup = useMultisigGroupStore.subscribe(invalidateChangedContext)
    invalidateChangedContext()
    return () => {
      unsubscribeWallet()
      unsubscribeGroup()
      attempt.current?.abort()
      closeReview()
    }
  }, [closeReview, contextKey, scope])

  const handleSessionClosed = useCallback(() => {
    activeReview.current = null
  }, [])

  const handleSigned = useCallback(() => {
    activeReview.current = null
  }, [])

  const selectedSlots = getMultisigSendSlots(group, selectedPhone)
  const amountZats = parseMultisigSendAmount(amount)
  const recipientAddress = recipient.trim()
  const isRecipientDraftValid =
    recipientAddress.length > 0 &&
    recipientAddress.length <= 2048 &&
    isMultisigSendRecipient(recipientAddress, scope.network)
  const isRecipientInvalid = recipientAddress.length > 0 && !isRecipientDraftValid
  const memoBytes = new TextEncoder().encode(memo).length
  const isAmountInvalid = amount.length > 0 && amountZats === null
  const availableBalance = balance?.confirmed?.shielded ?? balance?.shielded ?? '0'
  const amountFiat = amountZats === null ? null : formatSendFiatValue(amount, priceUsd)
  const network = scope.network === 'mainnet' ? 'mainnet' : 'testnet'
  const networkName = network === 'mainnet' ? 'Zcash' : 'Zcash Testnet'
  const fromAddress = (account?.networkAddresses?.[network] ?? account?.addresses)?.shielded
  const signerNames = group.devices
    .filter(device => device.slot !== 1 && selectedSlots?.includes(device.slot - 1))
    .map(device => device.name)
    .join(', ')
  const canPrepare =
    transactionHistory.status === 'ready' &&
    !transactionHistory.hasSignedWithoutTransaction &&
    unresolvedTransactions.length === 0 &&
    isRecipientDraftValid &&
    amountZats !== null &&
    memoBytes <= 512 &&
    selectedSlots !== null

  const cancelPreparation = () => {
    attempt.current?.abort()
    attempt.current = null
    setIsPreparing(false)
    setFeedback(null)
  }
  const prepareTransfer = async () => {
    if (!canPrepare || !amountZats || !selectedSlots || attempt.current) return
    const controller = new AbortController()
    const transport = signingTransport
    attempt.current = controller
    setIsPreparing(true)
    setFeedback(null)
    const assertCurrent = () => {
      const active = useWalletStore.getState()
      const current = resolveMultisigSendContext(
        scope,
        {
          network: active.currentNetwork,
          walletId: active.currentWalletId,
          accountId: active.currentAccountId,
          source: active.getCurrentAccount()?.source
        },
        useMultisigGroupStore.getState().getGroup(scope)
      )
      if (
        controller.signal.aborted ||
        invalidated.current ||
        !current ||
        JSON.stringify(current) !== contextKey
      ) {
        throw new DOMException('Multisig draft is no longer active', 'AbortError')
      }
    }
    try {
      const result = await withTimeout(
        prepareMultisigSend(
          {
            scope,
            groupId: group.groupId,
            rosterVersion: 1,
            to: recipientAddress,
            amountZats,
            ...(memo ? { memo } : {}),
            selectedSlots,
            transport
          },
          assertCurrent
        ),
        45_000,
        'Multisig preparation'
      )
      assertCurrent()
      if (result.available) {
        activeReview.current = result
        setPrepared({ review: result, transport })
      } else {
        setFeedback(
          result.reason === 'fee_quote_unavailable'
            ? 'The network fee quote is unavailable. Please try again.'
            : 'Multisig sending is unavailable in this wallet version.'
        )
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setFeedback(
          getMultisigSendErrorMessage(
            error instanceof TimeoutError ? new MultisigSendError('preparation_timeout') : error
          )
        )
      }
    } finally {
      controller.abort()
      if (attempt.current === controller) {
        attempt.current = null
        setIsPreparing(false)
      }
    }
  }
  const clearFeedback = () => setFeedback(null)

  const cancelReview = async () => {
    const review = prepared?.review
    if (!review || isCancelling) return
    setIsCancelling(true)
    try {
      await cancelMultisigSend(authorityFromReview(review))
      activeReview.current = null
      setPrepared(null)
      setFeedback(null)
    } catch {
      setFeedback('Unable to close this review. Please try again or wait for it to expire.')
    } finally {
      setIsCancelling(false)
    }
  }

  if (isInvalidated) {
    return (
      <SendLayout
        footer={
          <FlowButton variant="outline" onClick={() => window.close()}>
            Close
          </FlowButton>
        }
      >
        <InlineError message="The account, network or signing group changed. Open Send again to start a new transfer." />
      </SendLayout>
    )
  }

  if (prepared && isApproved) {
    return (
      <SendSigning
        review={prepared.review}
        transport={prepared.transport}
        group={group}
        onClose={() => window.close()}
        onBack={() => {
          activeReview.current = null
          setPrepared(null)
          setIsApproved(false)
          setFeedback(null)
        }}
        onSessionClosed={handleSessionClosed}
        onSigned={handleSigned}
      />
    )
  }

  if (
    !prepared &&
    (transactionHistory.hasSignedWithoutTransaction || unresolvedTransactions.length)
  ) {
    return (
      <SendPendingTransactions
        transactions={unresolvedTransactions}
        recoveryStatus={transactionHistory.recoveryStatus}
        isRefreshing={transactionHistory.status === 'loading'}
        hasRefreshFailed={transactionHistory.status === 'error'}
        onRefresh={transactionHistory.refresh}
      />
    )
  }

  const isLocked = isPreparing || prepared !== null
  const selectRecipient = () =>
    openModal<string>({
      title: 'Select Recipient',
      showCloseButton: true,
      scroll: 'body',
      fixedHeight: true,
      body: (resolve, close) => (
        <RecipientSelector
          chainId={getZcashChainId(network)}
          onSelect={address => {
            setRecipient(address)
            clearFeedback()
            close()
            resolve(address)
          }}
        />
      )
    })

  return (
    <div className="page-container page-container--tab">
      <PageHeader title="Send" showBack onBack={() => window.close()} />
      <SendFormView
        adapter={{
          recipient: {
            id: 'multisig-recipient',
            value: recipient,
            onChange: value => {
              setRecipient(value)
              clearFeedback()
            },
            placeholder: 'Recipient address',
            invalid: isRecipientInvalid,
            disabled: isLocked,
            onSelectRecipient: isLocked ? undefined : () => void selectRecipient(),
            network: { name: networkName, icon: 'zcash' },
            notice: isRecipientInvalid && (
              <TransactionNotice
                id="multisig-recipient-error"
                message="Enter a unified address with an Orchard receiver. Transparent and Sapling addresses are not supported."
              />
            )
          },
          amount: {
            ariaLabel: 'ZEC amount',
            value: amount,
            onChange: value => {
              setAmount(value)
              clearFeedback()
            },
            invalid: isAmountInvalid,
            describedBy: isAmountInvalid ? 'multisig-amount-error' : undefined,
            disabled: isLocked
          },
          asset: { symbol: 'ZEC', nativeChain: 'zcash', blockchain: 'zec', networkName },
          balance: { value: availableBalance }
        }}
        footer={
          <>
            <SendFormActions
              disabled={!canPrepare || isLocked}
              loading={isPreparing}
              onContinue={() => void prepareTransfer()}
            />
            {isPreparing && (
              <Button variant="ghost" className="mt-2 h-[45px] w-full" onClick={cancelPreparation}>
                Cancel
              </Button>
            )}
          </>
        }
      >
        <div className="space-y-4">
          {isAmountInvalid ? (
            <TransactionNotice
              id="multisig-amount-error"
              tone="warning"
              message="Enter a positive ZEC amount with up to 8 decimal places."
            />
          ) : (
            amountFiat && <p className="-mt-2 px-1 text-xs text-muted">~{amountFiat}</p>
          )}
          <SendRouteInfoCard
            networkFee="Standard"
            extra={
              <div className="flex min-h-5 items-center justify-between gap-3">
                <span className="text-muted">Multisig</span>
                <button
                  type="button"
                  aria-haspopup="dialog"
                  aria-label={`Signers and signing method: ${signerNames}, ${TRANSPORT_LABELS[signingTransport]}`}
                  disabled={isLocked}
                  onClick={() => setIsSetupOpen(true)}
                  className="wallet-interactive inline-flex min-w-0 items-center gap-1.5 rounded text-right hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-50"
                >
                  <span className="min-w-0 truncate">
                    {signerNames} · {TRANSPORT_LABELS[signingTransport]}
                  </span>
                  <MultisigBadge threshold={group.threshold} />
                  <Icon icon="lucide:chevron-right" width={14} height={14} className="shrink-0" />
                </button>
              </div>
            }
          />
          <div>
            <button
              type="button"
              aria-expanded={isMemoOpen}
              aria-controls="multisig-send-memo-panel"
              onClick={() => setIsMemoOpen(value => !value)}
              className="wallet-interactive flex w-full items-center justify-between rounded px-1 text-xs text-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              <span>Memo (optional)</span>
              <Icon
                icon="lucide:chevron-down"
                width={16}
                height={16}
                className={cn('transition-transform', isMemoOpen && 'rotate-180')}
              />
            </button>
            {isMemoOpen && (
              <div id="multisig-send-memo-panel" className="mt-1.5">
                <textarea
                  aria-label="Memo"
                  value={memo}
                  disabled={isLocked}
                  onChange={event => {
                    setMemo(event.target.value)
                    clearFeedback()
                  }}
                  placeholder="Add a private memo"
                  rows={2}
                  aria-invalid={memoBytes > 512 || undefined}
                  className="w-full resize-none rounded-xl border border-border/60 bg-card/50 px-4 py-3 text-sm placeholder:text-muted/50 focus:border-primary/50 focus:outline-none disabled:opacity-40"
                />
                {memo && (
                  <p
                    className={cn(
                      'mt-1 px-1 text-right text-xs',
                      memoBytes > 512 ? 'text-danger' : 'text-muted'
                    )}
                  >
                    {memoBytes}/512 bytes
                  </p>
                )}
              </div>
            )}
          </div>
          {transactionHistory.status === 'loading' && (
            <div role="status" className="px-1 text-xs text-muted">
              Checking saved transfers…
            </div>
          )}
          {transactionHistory.status === 'error' && (
            <TransactionNotice
              message="Unable to read saved transfers. Check status before preparing another payment."
              onRetry={transactionHistory.refresh}
            />
          )}
          {feedback && !prepared && <TransactionNotice tone="error" message={feedback} />}
        </div>
      </SendFormView>
      <SigningSetupSheet
        open={isSetupOpen && !isLocked}
        group={group}
        selectedSlots={selectedSlots}
        transport={signingTransport}
        onSelectPhone={slot => {
          setSelectedPhone(slot)
          clearFeedback()
        }}
        onSelectTransport={value => {
          setSigningTransport(value)
          clearFeedback()
        }}
        onClose={() => setIsSetupOpen(false)}
      />
      {prepared && (
        <SendReview
          review={prepared.review}
          transport={prepared.transport}
          group={group}
          networkName={networkName}
          fromAddress={fromAddress}
          fiatValue={formatSendFiatValue(amount, priceUsd)}
          isCancelling={isCancelling}
          feedback={feedback}
          onApprove={() => {
            if (Date.now() >= prepared.review.binding.expiresAt || invalidated.current) {
              void cancelReview()
              return
            }
            setFeedback(null)
            setIsApproved(true)
          }}
          onCancel={() => void cancelReview()}
        />
      )}
    </div>
  )
}
