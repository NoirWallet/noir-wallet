import { useCallback, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useCopyToClipboard } from '@/popup/components/common/CopyToast'
import { useBonsaiAddress, usePortfolioSnapshot } from '@/popup/hooks/usePortfolioSnapshot'
import type { AccountNetworkView } from '@/services/account/account-networks-client'
import type { AddressMode, ReadyAddressListScope } from '../utils/scope'
import { receiveFocusedChainId, type AddressQrTarget, type PrivateAddressAction } from '../utils/qr'

export function useActions(scope: ReadyAddressListScope) {
  const { walletId, accountId, active, receive } = scope
  const { copyToClipboard, showToast, isCopied, copyFailed } = useCopyToClipboard()
  const bonsai = useBonsaiAddress(walletId, accountId)
  const [qrTarget, setQrTarget] = useState<AddressQrTarget | null>(null)
  const [privateAddressAction, setPrivateAddressAction] = useState<PrivateAddressAction | null>(
    null
  )
  const [evmExpanded, setEvmExpanded] = useState(false)
  const [params] = useSearchParams()

  usePortfolioSnapshot(walletId, accountId, {
    enabled: active && receive,
    autoRefresh: false,
    focusedChainId: receiveFocusedChainId(qrTarget, params.get('chainId'))
  })

  const resetActions = useCallback(() => {
    setQrTarget(null)
    setPrivateAddressAction(null)
  }, [])

  const hidePrivateAddresses = useCallback(() => {
    setQrTarget(target => (target?.confidential ? null : target))
    setPrivateAddressAction(null)
  }, [])

  const copyAddress = (value: string, key: string) => {
    void copyToClipboard(value, key)
  }

  const showQr = (target: AddressQrTarget) => {
    if (target.confidential) {
      setPrivateAddressAction({ address: target.address.value, qrTarget: target })
      return
    }
    setQrTarget(target)
  }

  const copyPrivateExecution = (address: string) => {
    setPrivateAddressAction({ address })
  }

  const copyEvmHeader = (address: string, mode: AddressMode) => {
    if (mode === 'private') {
      setPrivateAddressAction({ address })
      return
    }
    void copyToClipboard(address, 'evm-header')
  }

  const showEvmQr = (network: AccountNetworkView, address: string, mode: AddressMode) => {
    const target = network.addresses[0]
    if (!target || !address) return
    const qr: AddressQrTarget = {
      network,
      address: mode === 'private' ? { ...target, value: address } : target,
      displayName: 'Ethereum & EVM',
      confidential: mode === 'private'
    }
    if (mode === 'private') {
      setPrivateAddressAction({ address, qrTarget: qr })
      return
    }
    setQrTarget(qr)
  }

  const copyQrAddress = (target: AddressQrTarget) => {
    if (target.confidential) {
      setPrivateAddressAction({ address: target.address.value, copyKey: 'qr-address' })
      return
    }
    void copyToClipboard(target.address.value, 'qr-address', { toastOnSuccess: true })
  }

  const closeQr = () => setQrTarget(null)

  const closePrivateAddress = () => setPrivateAddressAction(null)

  const confirmPrivateAddress = () => {
    if (!privateAddressAction) return
    if (privateAddressAction.qrTarget) {
      setQrTarget(privateAddressAction.qrTarget)
      setPrivateAddressAction(null)
      return
    }
    void copyToClipboard(
      privateAddressAction.address,
      privateAddressAction.copyKey ?? 'private-confirm',
      { toastOnSuccess: true }
    ).then(copied => {
      if (copied) setPrivateAddressAction(null)
    })
  }

  return {
    copyToClipboard,
    showToast,
    isCopied,
    copyFailed,
    bonsai,
    qrTarget,
    privateAddressAction,
    evmExpanded,
    setEvmExpanded,
    resetActions,
    hidePrivateAddresses,
    copyAddress,
    showQr,
    copyPrivateExecution,
    copyEvmHeader,
    showEvmQr,
    copyQrAddress,
    closeQr,
    closePrivateAddress,
    confirmPrivateAddress
  }
}
