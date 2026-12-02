import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '@iconify/react'
import type { UR } from '@ngraveio/bc-ur'
import { cn } from '@/lib/utils'
import { toast } from '@/store/toast-store'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { getMultisigSendErrorMessage } from '@/core/multisig/send-errors'
import { DeviceCard, DeviceStatus } from '@/popup/components/multisig/DeviceCard'
import { FlowButton } from '@/popup/components/multisig/FlowButton'
import { PairingCodeSheet } from '@/popup/components/multisig/PairingCodeSheet'
import { Pill } from '@/popup/components/multisig/Pill'
import { createQrSigningTransport } from '@/popup/multisig/signing-transport'
import { createBleSigningTransport } from '@/popup/multisig/ble-signing-transport'
import { defaultLoadIdentity, loadSharedIdentity } from '@/popup/multisig/device-identity-cache'
import {
  authorityFromReview,
  cancelMultisigSend,
  closeMultisigSend,
  getMultisigSendRoster,
  ingestMultisigSend,
  startMultisigSend
} from '@/popup/services/multisig-send-client'
import type { VaultSendProgress, VaultSendReview } from '@/core/multisig/send-rpc'
import type { DeviceSlot, MultisigGroupRecord, MultisigTransportKind } from '@/core/multisig/types'
import type { MultisigEnvelope } from '@/core/multisig/messages'
import type { VaultSendTransaction } from '@/core/multisig/send-rpc'
import {
  SendTransactionProgress,
  SendTransactionRecovery,
  SendTransactionResult
} from './SendTransactionResult'
import { useMultisigSendSubmission } from './useMultisigSendSubmission'
import { QrExchangeSheet } from './QrExchangeSheet'
import { countMultisigApprovals, getMultisigSigningDeviceStatus } from './send-model'

interface SendSigningProps {
  review: VaultSendReview
  /** The transport this signing session was prepared for, chosen per transfer. */
  transport: MultisigTransportKind
  group: MultisigGroupRecord
  onClose: () => void
  /** Returns to the send form once this session is closed. */
  onBack: () => void
  onSessionClosed: () => void
  onSigned: () => void
}

type SigningView =
  | 'starting'
  | 'connecting'
  | 'active'
  | 'stopping'
  | 'stopped'
  | 'failed'
  | 'signed'

export function SendSigning({
  review,
  transport: signingTransport,
  group,
  onClose,
  onBack,
  onSessionClosed,
  onSigned
}: SendSigningProps) {
  const authority = useMemo(() => authorityFromReview(review), [review])
  const [view, setView] = useState<SigningView>('starting')
  const [progress, setProgress] = useState<VaultSendProgress | null>(null)
  const [outbound, setOutbound] = useState<MultisigEnvelope[]>([])
  const [isScanning, setIsScanning] = useState(false)
  const [scanCount, setScanCount] = useState(0)
  const [connectedSlots, setConnectedSlots] = useState<number[]>([])
  const [connectingSlot, setConnectingSlot] = useState<number | null>(null)
  const [sasChallenge, setSasChallenge] = useState<{
    slot: number
    code: string
    resolve: (accepted: boolean) => void
  } | null>(null)
  const [feedback, setFeedback] = useState<string | null>(null)
  const [rejectedSlot, setRejectedSlot] = useState<DeviceSlot | null>(null)
  const [isQrOpen, setIsQrOpen] = useState(signingTransport === 'qr')
  const [startedAt, setStartedAt] = useState<number | null>(null)
  const announcedSlots = useRef(new Set<number>())
  const isDisposed = useRef(false)
  const isTerminal = useRef(false)
  const hasSigned = useRef(false)
  const transport = useRef<ReturnType<typeof createQrSigningTransport> | null>(null)
  const bleTransport = useRef<ReturnType<typeof createBleSigningTransport> | null>(null)
  const sasResolver = useRef<((accepted: boolean) => void) | null>(null)
  const hasStarted = useRef(false)
  const effectGeneration = useRef(0)
  const notifyPhones = useCallback(
    async (transaction: VaultSendTransaction) => {
      if (signingTransport !== 'ble' || !transaction.outbound.length) return
      if (!bleTransport.current) throw new Error('Bluetooth signing connection ended')
      await bleTransport.current.send(transaction.outbound)
    },
    [signingTransport]
  )
  const submission = useMultisigSendSubmission(review, authority, notifyPhones)

  useEffect(() => {
    if (view !== 'signed' || submission.view !== 'signed') return
    const warnAboutUnsentSignature = (event: BeforeUnloadEvent) => {
      if (submission.hasSendStarted()) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warnAboutUnsentSignature)
    return () => window.removeEventListener('beforeunload', warnAboutUnsentSignature)
  }, [submission.hasSendStarted, submission.view, view])

  const stop = useCallback(
    async (nextView: 'stopped' | 'failed', message?: string): Promise<boolean> => {
      if (isTerminal.current) return false
      isTerminal.current = true
      transport.current?.dispose()
      transport.current = null
      bleTransport.current?.dispose()
      bleTransport.current = null
      sasResolver.current?.(false)
      sasResolver.current = null
      if (!isDisposed.current) setView('stopping')
      try {
        await cancelMultisigSend(authority)
        onSessionClosed()
        if (!isDisposed.current) {
          setView(nextView)
          setFeedback(message ?? null)
        }
        return true
      } catch {
        if (!isDisposed.current) {
          setView('failed')
          setFeedback(
            'The signing session could not be closed. Check this account before trying again.'
          )
        }
        return false
      }
    },
    [authority, onSessionClosed]
  )

  const applyProgress = useCallback(
    (next: VaultSendProgress) => {
      if (isDisposed.current || isTerminal.current) return
      const binding = next.binding
      if (
        binding.reviewId !== review.binding.reviewId ||
        binding.sessionId !== review.binding.sessionId ||
        binding.walletId !== review.binding.walletId ||
        binding.accountId !== review.binding.accountId ||
        binding.network !== review.binding.network ||
        binding.groupId !== review.binding.groupId ||
        binding.pcztDigest !== review.binding.pcztDigest ||
        JSON.stringify(binding.selectedSlots) !== JSON.stringify(review.binding.selectedSlots)
      ) {
        void stop('failed', 'The signing session changed. Check this account before trying again.')
        return
      }
      setProgress(next)
      for (const slot of next.status?.committedSlots ?? []) {
        if (slot === 0 || announcedSlots.current.has(slot)) continue
        announcedSlots.current.add(slot)
        const device = group.devices.find(entry => entry.slot === slot + 1)
        if (device) toast.success(`Device ${device.slot}: ${device.name} approved`)
      }
      if (next.phase === 'signed' && next.status?.phase === 'signed') {
        hasSigned.current = true
        isTerminal.current = true
        transport.current?.dispose()
        transport.current = null
        setOutbound([])
        setIsQrOpen(false)
        setView('signed')
        toast.success('Signatures collected')
        onSigned()
        return
      }
      if (next.phase !== 'signing' || !next.status || next.status.phase === 'aborted') {
        void stop('failed', 'Signing ended. Check this account before starting another transfer.')
        return
      }
      if (next.outbound.length) {
        if (signingTransport === 'qr') {
          transport.current?.setOutbound(next.outbound)
          setOutbound(transport.current?.getOutbound() ?? [])
          setIsScanning(false)
        } else {
          void bleTransport.current
            ?.send(next.outbound)
            .catch(() =>
              stop(
                'failed',
                'The Bluetooth signing connection ended. Check this account before trying again.'
              )
            )
        }
      }
      setView('active')
    },
    [group.devices, signingTransport, onSigned, review.binding, stop]
  )

  const handleEnvelope = useCallback(
    async (envelope: MultisigEnvelope) => {
      if (isDisposed.current || isTerminal.current) return
      try {
        const next = await ingestMultisigSend(authority, envelope)
        if (isDisposed.current || isTerminal.current) return
        applyProgress(next)
        setScanCount(count => count + 1)
      } catch (error) {
        // A refusal ends the session in Background, which reports it only as a failed ingest.
        // The sender here labels the row; it is not what closed the session.
        const sender = /^device-([23])$/.exec(envelope.sender_id)
        if (envelope.message_type === 'SIGN_REJECT' && sender) {
          setRejectedSlot(Number(sender[1]) as DeviceSlot)
          await stop('failed', 'A device rejected this transfer.')
        } else {
          await stop('failed', getMultisigSendErrorMessage(error))
        }
        throw new Error('Phone response rejected')
      }
    },
    [applyProgress, authority, stop]
  )

  useEffect(() => {
    const generation = ++effectGeneration.current
    let isEffectActive = true
    isDisposed.current = false
    isTerminal.current = false
    hasSigned.current = false
    if (signingTransport === 'qr') {
      transport.current = createQrSigningTransport({
        binding: review.binding,
        onEnvelope: handleEnvelope
      })
      void startMultisigSend(authority)
        .then(next => {
          if (isEffectActive) applyProgress(next)
        })
        .catch(error => {
          if (isEffectActive) return stop('failed', getMultisigSendErrorMessage(error))
        })
    } else {
      void Promise.all([getMultisigSendRoster(authority), loadSharedIdentity(defaultLoadIdentity)])
        .then(([roster, identity]) => {
          if (!isEffectActive || isDisposed.current || isTerminal.current) return
          bleTransport.current = createBleSigningTransport({
            binding: review.binding,
            roster,
            identity,
            onSas: (slot, code) =>
              new Promise(resolve => {
                if (isDisposed.current || isTerminal.current) {
                  resolve(false)
                  return
                }
                sasResolver.current = resolve
                setSasChallenge({ slot, code, resolve })
              }),
            onEnvelope: handleEnvelope,
            onDisconnected: () => {
              void stop(
                'failed',
                'The Bluetooth signing connection ended. Check this account before trying again.'
              )
            }
          })
          setView('connecting')
        })
        .catch(error => {
          if (isEffectActive) return stop('failed', getMultisigSendErrorMessage(error))
        })
    }
    const timer = window.setTimeout(
      () => void stop('stopped', 'This signing session expired.'),
      Math.max(0, review.binding.expiresAt - Date.now())
    )
    return () => {
      isEffectActive = false
      isDisposed.current = true
      window.clearTimeout(timer)
      transport.current?.dispose()
      transport.current = null
      bleTransport.current?.dispose()
      bleTransport.current = null
      sasResolver.current?.(false)
      sasResolver.current = null
      queueMicrotask(() => {
        if (effectGeneration.current !== generation) return
        if (hasSigned.current) void closeMultisigSend(authority).catch(() => {})
        else if (!isTerminal.current) void cancelMultisigSend(authority).catch(() => {})
      })
    }
  }, [applyProgress, authority, signingTransport, handleEnvelope, review.binding, stop])

  const connectPhone = (slot: number) => {
    if (view !== 'connecting' || connectingSlot !== null || !bleTransport.current) return
    setConnectingSlot(slot)
    setFeedback(null)
    // Web Bluetooth requires its chooser to begin in this click gesture.
    void bleTransport.current
      .connect(slot)
      .then(() => {
        if (isDisposed.current || isTerminal.current) return
        const connected = bleTransport.current?.connectedSlots() ?? []
        setConnectedSlots(connected)
        if (
          !hasStarted.current &&
          review.binding.selectedSlots.every(
            selected => selected === 0 || connected.includes(selected)
          )
        ) {
          hasStarted.current = true
          setView('starting')
          void startMultisigSend(authority)
            .then(applyProgress)
            .catch(error => stop('failed', getMultisigSendErrorMessage(error)))
        }
      })
      .catch(() => {
        if (!isDisposed.current && !isTerminal.current) {
          setFeedback(
            'Unable to connect and verify this phone. Try its Bluetooth connection again.'
          )
        }
      })
      .finally(() => {
        if (!isDisposed.current) setConnectingSlot(null)
      })
  }

  const answerSas = (accepted: boolean) => {
    sasChallenge?.resolve(accepted)
    sasResolver.current = null
    setSasChallenge(null)
  }

  const scanQr = async (ur: UR) => {
    if (view !== 'active' || isTerminal.current || !transport.current) return 'ignored' as const
    const outcome = await transport.current.ingestQr(ur)
    if (isTerminal.current || isDisposed.current) return outcome
    if (outcome !== 'accepted' && !isDisposed.current) {
      setFeedback(
        outcome === 'duplicate'
          ? 'This phone response was already scanned.'
          : 'Unrecognized phone response.'
      )
      setScanCount(count => count + 1)
    } else if (!isDisposed.current) {
      setFeedback(null)
    }
    return outcome
  }

  const selectedSlots = review.binding.selectedSlots
  const signingPhones = group.devices.filter(
    device => device.slot !== 1 && selectedSlots.includes(device.slot - 1)
  )
  const phoneNames = signingPhones.map(device => device.name).join(' and ')
  const ownerName = group.devices.find(device => device.role === 'owner')?.name
  const isEnded = view === 'stopped' || view === 'failed'
  const isCollected = view === 'signed'
  const approvals = countMultisigApprovals(selectedSlots, progress?.status ?? null)
  const remaining = selectedSlots.length - approvals
  const summary = review.summary

  const sendTransfer = () => {
    setStartedAt(Date.now())
    void submission.sendTransfer()
  }
  const closeFooter = (
    <div className="space-y-3">
      <FlowButton
        variant="outline"
        disabled={submission.view === 'checking'}
        aria-busy={submission.view === 'checking'}
        onClick={() => void submission.checkStatus(true)}
      >
        {submission.view === 'checking' ? 'Checking status…' : 'Check status'}
      </FlowButton>
      <FlowButton onClick={onClose}>Close</FlowButton>
    </div>
  )

  if (isCollected && submission.view !== 'signed') {
    const transaction = submission.transaction
    const isSettled =
      transaction?.phase === 'broadcast' ||
      transaction?.phase === 'confirmed' ||
      transaction?.phase === 'expired'
    return (
      <div className="page-container page-container--tab">
        {/* The tab layout centers only header, content and footer, so the result repeats it. */}
        <div className="mx-auto flex min-h-0 w-full max-w-[440px] flex-1 flex-col">
          {transaction ? (
            <SendTransactionResult
              transaction={transaction}
              notice={submission.notice}
              reason={isSettled ? null : submission.failure}
              startedAt={startedAt}
              footer={isSettled ? <FlowButton onClick={onClose}>Done</FlowButton> : closeFooter}
            />
          ) : submission.view === 'expired' ? (
            <SendTransactionRecovery
              isExpired
              notice={submission.notice ?? 'This transfer expired without being broadcast.'}
              reason={submission.failure}
              footer={<FlowButton onClick={onClose}>Close</FlowButton>}
            />
          ) : submission.view === 'recovery' ? (
            <SendTransactionRecovery
              notice={
                submission.notice ??
                'The signed transaction needs recovery. Do not start another payment.'
              }
              reason={submission.failure}
              footer={closeFooter}
            />
          ) : (
            <SendTransactionProgress
              title={submission.view === 'checking' ? 'Checking Status' : 'Building Transaction'}
              summary={summary}
              startedAt={startedAt}
            />
          )}
        </div>
      </div>
    )
  }

  const title = isEnded
    ? 'Multisig Failed'
    : isCollected
      ? 'Signatures Collected'
      : view === 'connecting'
        ? 'Connect Your Devices'
        : view === 'stopping'
          ? 'Closing Signing Session'
          : view === 'starting'
            ? 'Starting Signing'
            : 'Collecting Signatures'
  const hint = isEnded
    ? null
    : isCollected
      ? 'Confirm to build and broadcast the transfer. Closing this tab now requires recovery before another payment.'
      : view === 'connecting'
        ? 'Select each phone to connect it over Bluetooth.'
        : view === 'active' && signingTransport === 'qr'
          ? 'Select a phone to exchange QR codes with it.'
          : view === 'active'
            ? remaining > 0
              ? 'Approve this transfer in the Guardians app.'
              : 'Finishing the signatures…'
            : null

  return (
    <div className="page-container page-container--tab">
      <div className="page-content flex flex-col">
        <div className="flex justify-end">
          <Pill tone="muted" className="h-7 gap-1.5 px-2.5 text-xs">
            <Icon
              icon={signingTransport === 'ble' ? 'lucide:bluetooth' : 'lucide:qr-code'}
              width={14}
              height={14}
              aria-hidden="true"
            />
            {signingTransport === 'ble' ? 'Bluetooth' : 'QR code'}
          </Pill>
        </div>
        <div className="mt-2 flex flex-col items-center text-center">
          <div
            className={cn(
              'flex size-16 items-center justify-center rounded-full',
              isEnded ? 'bg-danger/15 text-danger' : 'bg-primary/15 text-primary'
            )}
          >
            <Icon
              icon={
                isEnded
                  ? 'lucide:shield-off'
                  : view === 'starting' || view === 'stopping'
                    ? 'lucide:loader-2'
                    : 'lucide:shield'
              }
              width={28}
              height={28}
              className={cn(
                (view === 'starting' || view === 'stopping') &&
                  'animate-spin motion-reduce:animate-none'
              )}
              aria-hidden="true"
            />
          </div>
          <h1 role="status" className={cn('mt-4 text-lg font-semibold', isEnded && 'text-danger')}>
            {title}
          </h1>
        </div>
        <div className="mt-6 flex min-w-0 items-center justify-between gap-3">
          {ownerName ? <Pill tone="account">{ownerName}</Pill> : <span />}
          <div className="flex shrink-0 items-center gap-2">
            {!isEnded && remaining > 0 && (
              <Pill tone="primary">
                {remaining} more {remaining === 1 ? 'device' : 'devices'} needed
              </Pill>
            )}
            <span
              className="text-base font-semibold tabular-nums"
              aria-label={`${approvals} of ${selectedSlots.length} approved`}
            >
              <span className="text-primary">{approvals}</span>/{selectedSlots.length}
            </span>
          </div>
        </div>
        <div className="mt-3 space-y-3" role="list" aria-label="Signing devices">
          {group.devices.map(device => {
            const slot = device.slot - 1
            const status = getMultisigSigningDeviceStatus({
              slot: device.slot,
              selectedSlots,
              status: progress?.status ?? null,
              rejectedSlot,
              isLive: view === 'active'
            })
            const isSigningPhone = device.slot !== 1 && selectedSlots.includes(slot)
            const isConnected = connectedSlots.includes(slot)
            const canConnect =
              view === 'connecting' && isSigningPhone && !isConnected && connectingSlot === null
            const canExchange = view === 'active' && signingTransport === 'qr' && isSigningPhone
            return (
              <div key={device.slot} role="listitem">
                <DeviceCard
                  slot={device.slot}
                  role={device.role}
                  title={device.name}
                  subtitle={device.model}
                  status={
                    view === 'connecting' && isSigningPhone
                      ? isConnected
                        ? 'connected'
                        : connectingSlot === slot
                          ? 'waiting'
                          : 'not_connected'
                      : status
                  }
                  onClick={
                    canConnect
                      ? () => connectPhone(slot)
                      : canExchange
                        ? () => setIsQrOpen(true)
                        : undefined
                  }
                  trailing={
                    canConnect ? (
                      <span className="flex shrink-0 items-center gap-1 text-xs text-primary">
                        <Icon icon="lucide:bluetooth" width={14} height={14} aria-hidden="true" />
                        Connect
                      </span>
                    ) : canExchange ? (
                      <span className="flex shrink-0 items-center gap-2">
                        <DeviceStatus status={status} />
                        <Icon
                          icon="lucide:chevron-right"
                          width={16}
                          height={16}
                          className="text-muted"
                          aria-hidden="true"
                        />
                      </span>
                    ) : undefined
                  }
                />
              </div>
            )
          })}
        </div>
        {/* A deferred send takes the hint's place so its reason stays above the fold. */}
        {isCollected && submission.notice ? (
          <TransactionNotice className="mt-4" tone="warning" message={submission.notice} />
        ) : (
          hint && <p className="mt-4 text-center text-xs text-muted">{hint}</p>
        )}
        {feedback && <TransactionNotice className="mt-4" tone="error" message={feedback} />}
      </div>
      <div className="page-footer">
        {isEnded ? (
          <FlowButton onClick={onBack}>Go back</FlowButton>
        ) : isCollected ? (
          <FlowButton onClick={sendTransfer}>Confirm</FlowButton>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <FlowButton
              variant="outline"
              disabled={view !== 'active' && view !== 'connecting'}
              onClick={async () => {
                if (await stop('stopped')) onBack()
              }}
            >
              Cancel
            </FlowButton>
            <FlowButton disabled>Confirm</FlowButton>
          </div>
        )}
      </div>
      <PairingCodeSheet
        open={sasChallenge !== null}
        mode="compare"
        device={group.devices.find(device => device.slot - 1 === sasChallenge?.slot) ?? null}
        code={sasChallenge?.code ?? null}
        expiresAt={null}
        error={null}
        success={false}
        onConfirm={() => answerSas(true)}
        onResend={() => {}}
        onCancel={() => answerSas(false)}
      />
      {signingTransport === 'qr' && (
        <QrExchangeSheet
          open={isQrOpen && view === 'active'}
          phoneNames={phoneNames}
          outbound={outbound}
          isScanning={isScanning}
          scanCount={scanCount}
          onToggleScan={() => setIsScanning(value => !value)}
          onScan={scanQr}
          onClose={() => setIsQrOpen(false)}
        />
      )}
    </div>
  )
}
