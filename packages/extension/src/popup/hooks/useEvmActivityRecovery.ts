import { getChainAdapter, requireAccountTransfer } from '@/services/chains'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { EvmNonceRecoveryState } from '@/core/chains/evm/runtime-contract'
import { shareInFlight } from '@/lib/async-utils'
import { isWalletPageActive, watchWalletActivity } from '@/store/wallet-activity'
import { EvmWalletClientError } from '@/core/chains/evm/runtime-response'
import type { EvmTransferReview } from '@/services/chains/evm/evm-wallet-client'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import {
  usesWalletSigning,
  resumeHardwareExternalSignature
} from '@/services/hardware/wallet-signing'
import { completeHardwareExternalSignature, handoffWalletConfirm } from '@/popup/lib/wallet-signing'
import {
  readEvmActivityRecoveryReview,
  wasEvmActivityBroadcast,
  type EvmActivityRecoveryNetwork,
  type EvmActivityRecoveryTarget
} from '@/services/activity/evm-activity-recovery'

const evmAdapter = getChainAdapter('evm')

const RECOVERY_RECHECK_MS = 15_000

export function useEvmRecoveryNetworks(
  networks: readonly EvmActivityRecoveryNetwork[],
  scope: EvmActivityRecoveryTarget['scope'],
  executionMode: EvmActivityRecoveryTarget['executionMode'],
  pendingEvmChainKey: string,
  open: boolean
) {
  const chainKey = networks.map(entry => entry.chainId).join(',')
  const scopeKey = JSON.stringify([
    scope.keyDomainId,
    scope.accountId,
    executionMode,
    networks.map(entry => [entry.chainId, entry.address])
  ])
  const [issues, setIssues] = useState<ReadonlyMap<string, EvmNonceRecoveryState>>(() => new Map())

  useEffect(() => {
    if (open || !chainKey) return
    const pending = new Set(pendingEvmChainKey.split(','))
    const timers = new Set<ReturnType<typeof setTimeout>>()
    let generation = 0
    const check = async (chainId: string, request: number) => {
      const key = `${scopeKey}:${chainId}`
      const recovery = await shareInFlight(`nonce-recovery:${key}`, () =>
        evmAdapter.transaction.getNonceRecovery(chainId, executionMode)
      ).catch(() => null)
      if (request !== generation || !isWalletPageActive()) return
      setIssues(current => {
        if (!recovery && !current.has(key)) return current
        const next = new Map(current)
        if (recovery) next.set(key, recovery)
        else next.delete(key)
        return next
      })
      if (recovery || pending.has(chainId)) {
        const timer = setTimeout(() => {
          timers.delete(timer)
          void check(chainId, request)
        }, RECOVERY_RECHECK_MS)
        timers.add(timer)
      }
    }
    const stop = () => {
      generation++
      timers.forEach(clearTimeout)
      timers.clear()
    }
    const refresh = () => {
      stop()
      setIssues(new Map())
      if (!isWalletPageActive()) return
      for (const chainId of chainKey.split(',')) void check(chainId, generation)
    }
    const unsubscribe = watchWalletActivity(refresh)
    refresh()
    return () => {
      unsubscribe()
      stop()
    }
  }, [scopeKey, chainKey, executionMode, pendingEvmChainKey, open])

  return networks.flatMap(entry => {
    const recovery = issues.get(`${scopeKey}:${entry.chainId}`)
    return recovery ? [{ ...entry, recovery }] : []
  })
}

type RecoveryReview = NonNullable<ReturnType<typeof readEvmActivityRecoveryReview>>

type QueueAction = 'check' | 'retry' | 'prepare' | 'approve'

function rejectReview(review: EvmTransferReview) {
  return evmAdapter.transaction.reject(review.graph.root.id).catch(() => {})
}

export function useEvmActivityRecovery(
  target: EvmActivityRecoveryTarget,
  initialRecovery: EvmNonceRecoveryState
) {
  const { chainId, executionMode } = target
  const { activeAccount } = useActiveAccountNetworks()
  const hostedSigning = usesWalletSigning(activeAccount?.walletSource)
  const [recovery, setRecovery] = useState<EvmNonceRecoveryState | null>(initialRecovery)
  const [review, setReview] = useState<RecoveryReview | null>(null)
  const [busy, setBusy] = useState<QueueAction | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [outcome, setOutcome] = useState<string | null>(null)
  const operation = useRef<QueueAction | null>(null)
  const pendingReview = useRef<EvmTransferReview | null>(null)
  const lifetime = useRef<object | null>(null)

  useLayoutEffect(() => {
    lifetime.current = {}
    return () => {
      lifetime.current = null
      operation.current = null
      const pending = pendingReview.current
      pendingReview.current = null
      if (pending) void rejectReview(pending)
    }
  }, [])

  const run = async (action: QueueAction, perform: (isCurrent: () => boolean) => Promise<void>) => {
    const instance = lifetime.current
    if (!instance || operation.current) return
    const isCurrent = () => lifetime.current === instance
    operation.current = action
    setBusy(action)
    setError(null)
    setOutcome(null)
    try {
      await perform(isCurrent)
    } catch (cause) {
      if (isCurrent()) {
        setRecovery(null)
        setError(
          cause instanceof EvmWalletClientError && cause.code === 'insufficient-funds'
            ? 'Not enough funds for the network fee.'
            : 'Unable to continue recovery. Check the transaction queue again.'
        )
      }
    } finally {
      if (isCurrent()) {
        operation.current = null
        setBusy(null)
      }
    }
  }

  const readQueue = () => evmAdapter.transaction.getNonceRecovery(chainId, executionMode)
  const reportCompletedRetry = async (transactionId: string, isCurrent: () => boolean) => {
    if (
      activeAccount?.walletId !== target.scope.keyDomainId ||
      activeAccount.accountId !== target.scope.accountId
    )
      return false
    const adapter = getChainAdapter({
      family: 'evm',
      chainId,
      account: activeAccount,
      mode: executionMode
    })
    const model = await adapter.activity.getHistory().catch(() => null)
    if (!isCurrent() || !model || !wasEvmActivityBroadcast(model.items, target, transactionId)) {
      return false
    }
    setRecovery(null)
    setOutcome('Transaction broadcast.')
    return true
  }

  const check = () =>
    run('check', async isCurrent => {
      setRecovery(null)
      const next = await readQueue()
      if (!isCurrent()) return
      setRecovery(next)
      if (!next) setOutcome('No nonce recovery needed.')
    })

  const retry = () =>
    run('retry', async isCurrent => {
      if (recovery?.action !== 'retry-broadcast' || !recovery.transactionId) return
      const transactionId = recovery.transactionId
      const next = await readQueue()
      if (!isCurrent()) return
      if (
        next?.action !== 'retry-broadcast' ||
        next.pendingNonce !== recovery.pendingNonce ||
        next.transactionId !== transactionId
      ) {
        const broadcast = await reportCompletedRetry(transactionId, isCurrent)
        if (!broadcast && isCurrent()) {
          setRecovery(null)
          setError('The transaction queue changed. Check it again.')
        }
        return
      }
      const submission = await evmAdapter.transaction
        .resumeBroadcast(transactionId)
        .catch(async error => {
          if (isCurrent() && (await reportCompletedRetry(transactionId, isCurrent))) return null
          throw error
        })
      if (!submission || !isCurrent()) return
      setRecovery(null)
      setOutcome(
        submission.status === 'broadcast'
          ? 'Transaction broadcast.'
          : 'Transaction is still waiting to be broadcast.'
      )
    })

  const prepare = () =>
    run('prepare', async isCurrent => {
      if (recovery?.action !== 'fill-gap') return
      const next = await readQueue()
      if (!isCurrent()) return
      if (next?.action !== 'fill-gap' || next.pendingNonce !== recovery.pendingNonce) {
        setRecovery(null)
        setError('The transaction queue changed. Check it again.')
        return
      }
      const transfer = await requireAccountTransfer(
        'evm',
        chainId,
        activeAccount,
        executionMode
      ).prepareNonceRecovery()
      const details = readEvmActivityRecoveryReview(transfer, target, recovery.pendingNonce)
      if (!isCurrent() || !details) {
        await rejectReview(transfer)
        if (isCurrent()) {
          setRecovery(null)
          setError('The recovery review changed. Check the transaction queue again.')
        }
        return
      }
      pendingReview.current = transfer
      setReview(details)
    })

  const back = () => {
    if (operation.current || !pendingReview.current) return
    const transfer = pendingReview.current
    pendingReview.current = null
    setReview(null)
    setRecovery(null)
    void rejectReview(transfer)
  }

  const approve = () =>
    run('approve', async isCurrent => {
      const transfer = pendingReview.current
      if (!transfer) return
      pendingReview.current = null
      setReview(null)
      setRecovery(null)
      if (transfer.review.expiresAt <= Date.now()) {
        await rejectReview(transfer)
        if (isCurrent()) setError('The review expired. Check the transaction queue again.')
        return
      }
      try {
        if (await handoffWalletConfirm(hostedSigning)) {
          await rejectReview(transfer)
          return
        }
        const submission = await requireAccountTransfer(
          'evm',
          chainId,
          activeAccount,
          executionMode
        ).sendTransaction(transfer)
        if (submission.status === 'external-signature-required') {
          if (!isCurrent()) {
            await rejectReview(transfer)
            return
          }
          const outcome = await completeHardwareExternalSignature({
            family: 'evm',
            transactionId: submission.transactionId,
            title: 'Recovery',
            network: chainId
          })
          if (outcome === 'signed') {
            const resumed = await resumeHardwareExternalSignature('evm', submission.transactionId)
            if (isCurrent()) {
              setOutcome(
                resumed.status === 'broadcast'
                  ? 'Recovery transaction broadcast.'
                  : 'Recovery transaction is waiting to be broadcast.'
              )
            }
            return
          }
          if (isCurrent()) window.close()
        } else if (isCurrent()) {
          setOutcome(
            submission.status === 'broadcast'
              ? 'Recovery transaction broadcast.'
              : 'Recovery transaction is waiting to be broadcast.'
          )
        }
      } catch (cause) {
        await rejectReview(transfer)
        throw cause
      }
    })

  return { recovery, review, busy, error, outcome, check, retry, prepare, back, approve }
}
