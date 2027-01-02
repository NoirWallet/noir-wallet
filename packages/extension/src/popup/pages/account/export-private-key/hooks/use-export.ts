import { useEffect, useState } from 'react'
import { useTranslation } from '@/i18n'
import { useNavigate } from '@/popup/provider/Router'
import { useCopyToClipboard } from '@/popup/components/common/CopyToast'
import {
  getPrivateKeyExportErrorMessage,
  privateKeyManageErrorMessage,
  type PrivateKeyExportFormat,
  type PrivateKeyFooterAction
} from '@/services/wallet/private-key-export'
import type { AccountNetworkView } from '@/services/account/account-networks-client'
import { requestNearAccessKeyVerifyPassword } from '@/services/chains/near/near-access-key-client'
import { nearAccessKeysPath } from '@/popup/pages/near/access-keys/access-key-screen'
import { readExportPrivateKeyResult } from '../utils/export'
import type { BitcoinAddressType } from '../components/bitcoin-type-picker'

export function useExport(input: {
  readonly walletId: string
  readonly accountId: string
  readonly selected: AccountNetworkView | undefined
  readonly bitcoinAddressType: BitcoinAddressType
  readonly footerAction: PrivateKeyFooterAction
  readonly loadAttempt: number
}) {
  const { t } = useTranslation()
  const { replace } = useNavigate()
  const { copyToClipboard, showToast, copiedKey } = useCopyToClipboard()
  const [password, setPassword] = useState('')
  const [privateKey, setPrivateKey] = useState('')
  const [format, setFormat] = useState<PrivateKeyExportFormat | null>(null)
  const [visible, setVisible] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  useEffect(() => {
    setErrorMessage(null)
  }, [input.accountId, input.loadAttempt, input.walletId])

  const changePassword = (next: string) => {
    setPassword(next)
    setErrorMessage(null)
  }

  const exportKey = async () => {
    if (!input.selected) return
    setExporting(true)
    setErrorMessage(null)
    try {
      const { id: chainId, family } = input.selected.chain
      const response: unknown = await chrome.runtime.sendMessage({
        type: 'EXPORT_PRIVATE_KEY',
        walletId: input.walletId,
        accountId: input.accountId,
        chainId,
        password,
        ...(family === 'bitcoin' ? { bitcoinAddressType: input.bitcoinAddressType } : {})
      })
      const parsed = readExportPrivateKeyResult(response, input.selected.chain.family)
      if (!parsed.ok) {
        setErrorMessage(
          parsed.kind === 'invalid'
            ? t('account.invalidExport')
            : getPrivateKeyExportErrorMessage(parsed.message, t)
        )
        return
      }
      setPrivateKey(parsed.privateKey)
      setFormat(parsed.format)
      setPassword('')
      setVisible(false)
    } catch (reason) {
      setErrorMessage(getPrivateKeyExportErrorMessage(reason, t))
    } finally {
      setExporting(false)
    }
  }

  const manageNearKeys = async () => {
    if (
      input.selected?.chain.family !== 'near' ||
      !password ||
      !input.walletId ||
      !input.accountId
    ) {
      return
    }
    setExporting(true)
    setErrorMessage(null)
    try {
      const verified = await requestNearAccessKeyVerifyPassword({
        scope: { walletId: input.walletId, accountId: input.accountId },
        password
      })
      if (!verified.ok) {
        setErrorMessage(privateKeyManageErrorMessage(verified.messageKey, t))
        return
      }
      setPassword('')
      replace(nearAccessKeysPath({ walletId: input.walletId, accountId: input.accountId }))
    } finally {
      setExporting(false)
    }
  }

  const submitFooter = () => void (input.footerAction === 'manage' ? manageNearKeys() : exportKey())

  return {
    password,
    changePassword,
    privateKey,
    format,
    visible,
    setVisible,
    exporting,
    errorMessage,
    submitFooter,
    copyToClipboard,
    showToast,
    copiedKey
  }
}
