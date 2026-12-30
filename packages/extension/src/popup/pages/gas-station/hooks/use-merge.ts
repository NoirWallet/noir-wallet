import { useCallback, useEffect, useRef, useState } from 'react'
import { isGasStationMergeSourceWallet } from '@/lib/gas-station-merge-eligibility'
import { resolveGasStationPrimaryAccountFromCatalog } from '@/lib/gas-station-primary-account'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import type { GasStationBalance } from '../api/endpoints'
import { useGasStationAccountScope } from './use-gas-station-account-scope'

type SourceBalanceResult = { mergeable: false } | { mergeable: true; balance: GasStationBalance }

async function readSourceBalance(
  walletId: string,
  mainWalletId: string
): Promise<SourceBalanceResult> {
  const response: unknown = await chrome.runtime.sendMessage({
    type: 'GAS_STATION_SOURCE_BALANCE',
    walletId,
    mainWalletId
  })
  if (
    !response ||
    typeof response !== 'object' ||
    !('result' in response) ||
    !response.result ||
    typeof response.result !== 'object'
  ) {
    throw new Error('Gas Station merge unavailable')
  }
  const result = response.result as SourceBalanceResult
  if (result.mergeable === false) return { mergeable: false }
  if (result.mergeable === true && result.balance && typeof result.balance.balance === 'string') {
    return result
  }
  throw new Error('Gas Station merge unavailable')
}

export function useGasStationMerge(onMerged?: () => void) {
  const { network, walletId, accountId, catalog, activeAccount, contextChanging } =
    useGasStationAccountScope()
  const mainWalletId = resolveGasStationPrimaryAccountFromCatalog(catalog)?.walletId ?? null
  const eligible =
    !contextChanging &&
    isGasStationMergeSourceWallet({
      mainWalletId,
      walletId,
      walletSource: activeAccount?.walletSource
    })
  const scope =
    eligible && walletId && accountId && mainWalletId ? `${network}:${walletId}:${accountId}` : null
  const [sourceBalance, setSourceBalance] = useState<string | null>(null)
  const [merging, setMerging] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [errorCode, setErrorCode] = useState<string | number | null>(null)
  const sequence = useRef(0)
  const idempotencyKey = useRef<string | null>(null)
  const onMergedRef = useRef(onMerged)
  onMergedRef.current = onMerged

  const refresh = useCallback(async () => {
    if (!scope || !walletId || !mainWalletId) {
      setSourceBalance(null)
      return
    }
    const requestId = ++sequence.current
    try {
      const result = await readSourceBalance(walletId, mainWalletId)
      if (requestId !== sequence.current) return
      setSourceBalance(result.mergeable ? result.balance.balance : null)
    } catch {
      if (requestId !== sequence.current) return
      setSourceBalance(null)
    }
  }, [mainWalletId, scope, walletId])

  useEffect(() => {
    setSourceBalance(null)
    setError(null)
    setErrorCode(null)
    idempotencyKey.current = null
    void refresh()
    const listener = (message: unknown, sender: chrome.runtime.MessageSender) => {
      if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'service-worker') return
      if (
        typeof message !== 'object' ||
        message === null ||
        (message as { type?: unknown }).type !== 'ACCOUNT_CONTEXT_CHANGED'
      ) {
        return
      }
      void refresh()
    }
    chrome.runtime.onMessage.addListener(listener)
    return () => {
      sequence.current++
      chrome.runtime.onMessage.removeListener(listener)
    }
  }, [refresh])

  const merge = useCallback(async () => {
    if (!walletId || !mainWalletId || merging) return false
    setMerging(true)
    setError(null)
    setErrorCode(null)
    if (!idempotencyKey.current) idempotencyKey.current = crypto.randomUUID()
    try {
      const response: unknown = await chrome.runtime.sendMessage({
        type: 'GAS_STATION_MERGE',
        walletId,
        mainWalletId,
        idempotency_key: idempotencyKey.current
      })
      if (!response || typeof response !== 'object' || !('result' in response)) {
        const code =
          response && typeof response === 'object' && 'code' in response
            ? (response.code as string | number | null)
            : null
        setErrorCode(code)
        throw new Error(
          response &&
            typeof response === 'object' &&
            'error' in response &&
            typeof response.error === 'string'
            ? response.error
            : 'Unable to merge this balance. Try again.'
        )
      }
      const result = response.result as { status?: string; error?: string | null }
      if (result.status === 'REJECTED') {
        setError(result.error || 'Unable to merge this balance. Try again.')
        return false
      }
      if (result.status !== 'DONE') {
        throw new Error('Unable to merge this balance. Try again.')
      }
      idempotencyKey.current = null
      setSourceBalance(null)
      onMergedRef.current?.()
      return true
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'Unable to merge this balance. Try again.'
      )
      return false
    } finally {
      setMerging(false)
    }
  }, [mainWalletId, merging, walletId])

  return {
    balance: sourceBalance,
    merging,
    error,
    errorCode,
    merge,
    refresh
  }
}
