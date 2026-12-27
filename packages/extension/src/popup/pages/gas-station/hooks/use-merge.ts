import { useCallback, useEffect, useRef, useState } from 'react'
import { isGasStationMergeSourceWallet } from '@/lib/gas-station-merge-eligibility'
import { resolveGasStationPrimaryAccountFromCatalog } from '@/lib/gas-station-primary-account'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import {
  GasStationMergeCommandError,
  mergeGasStationBalance,
  readGasStationSourceBalance
} from '@/services/gas-station/merge-client'
import { useGasStationAccountScope } from './use-gas-station-account-scope'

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
      const result = await readGasStationSourceBalance(walletId, mainWalletId)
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
      const result = await mergeGasStationBalance(walletId, mainWalletId, idempotencyKey.current)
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
      if (caught instanceof GasStationMergeCommandError) setErrorCode(caught.code)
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
