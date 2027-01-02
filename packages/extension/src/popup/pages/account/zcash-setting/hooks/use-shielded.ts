import { useEffect, useState } from 'react'
import { presentError } from '@/lib/errors'
import { useTranslation } from '@/i18n'
import { getOwnExtensionSenderContext } from '@/lib/runtime-sender'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'

export function useShielded({
  walletId,
  accountId,
  activeAccount,
  canRotateShielded,
  updateShieldedAddress
}: {
  readonly walletId: string
  readonly accountId: string
  readonly activeAccount: boolean
  readonly canRotateShielded: boolean
  readonly updateShieldedAddress: (address: string) => void
}) {
  const { t } = useTranslation()
  const [isRotatingShielded, setIsRotatingShielded] = useState(false)
  const [waitingForSync, setWaitingForSync] = useState<boolean | null>(null)
  const [rotationError, setRotationError] = useState<string | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [selectingAddress, setSelectingAddress] = useState<string | null>(null)
  const [historyError, setHistoryError] = useState<string | null>(null)

  useEffect(() => {
    if (!isRotatingShielded) return
    let cancelled = false
    let progressEvents = 0
    const onSyncProgress = (
      message: { type?: string; walletId?: string; isSyncing?: boolean },
      sender: chrome.runtime.MessageSender
    ) => {
      if (
        getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'service-worker' ||
        message.type !== 'SYNC_PROGRESS' ||
        message.walletId !== walletId ||
        typeof message.isSyncing !== 'boolean'
      ) {
        return
      }
      progressEvents += 1
      setWaitingForSync(message.isSyncing)
    }

    chrome.runtime.onMessage.addListener(onSyncProgress)
    void chrome.runtime
      .sendMessage({ type: 'GET_SYNC_STATE', walletId, accountId })
      .then(snapshot => {
        if (!cancelled && progressEvents === 0 && typeof snapshot?.isSyncing === 'boolean') {
          setWaitingForSync(snapshot.isSyncing)
        }
      })
      .catch(() => {})

    return () => {
      cancelled = true
      chrome.runtime.onMessage.removeListener(onSyncProgress)
    }
  }, [isRotatingShielded, walletId, accountId])

  const rotateShieldedAddress = async () => {
    if (!activeAccount || !canRotateShielded || isRotatingShielded || selectingAddress) return
    setRotationError(null)
    setWaitingForSync(null)
    setIsRotatingShielded(true)
    try {
      const addresses = await zcashWalletRuntimeClient.rotateShieldedReceiveAddress(
        walletId,
        accountId
      )
      updateShieldedAddress(addresses.shielded)
    } catch (error) {
      setRotationError(presentError(error, t, t('networks.generateFailed')))
    } finally {
      setIsRotatingShielded(false)
    }
  }

  const selectHistoryAddress = async (shielded: string) => {
    if (!activeAccount || isRotatingShielded || selectingAddress) return
    setHistoryError(null)
    setSelectingAddress(shielded)
    try {
      const addresses = await zcashWalletRuntimeClient.setShieldedReceiveAddress(
        walletId,
        accountId,
        shielded
      )
      updateShieldedAddress(addresses.shielded)
      setHistoryOpen(false)
    } catch (error) {
      setHistoryError(presentError(error, t, t('networks.selectAddressFailed')))
    } finally {
      setSelectingAddress(null)
    }
  }

  const openHistory = () => {
    setHistoryError(null)
    setHistoryOpen(true)
  }

  return {
    isRotatingShielded,
    waitingForSync,
    rotationError,
    historyOpen,
    setHistoryOpen,
    selectingAddress,
    historyError,
    rotateShieldedAddress,
    selectHistoryAddress,
    openHistory
  }
}
