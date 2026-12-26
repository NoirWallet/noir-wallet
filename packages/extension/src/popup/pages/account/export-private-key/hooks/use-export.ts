import { useCallback, useState } from 'react'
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
import { requestNearAccessKeyVerifyPassword } from '@/popup/pages/near/access-keys/access-key-client'
import { nearAccessKeysPath } from '@/popup/pages/near/access-keys/access-key-screen'
import {
  buildExportPrivateKeyMessage,
  canManageNearKeys,
  readExportPrivateKeyResult
} from '../utils/export'
import type { BitcoinAddressType } from '../utils/networks'

export function useExport(input: {
  readonly walletId: string
  readonly accountId: string
  readonly selected: AccountNetworkView | undefined
  readonly bitcoinAddressType: BitcoinAddressType
  readonly footerAction: PrivateKeyFooterAction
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

  const clearError = useCallback(() => {
    setErrorMessage(null)
  }, [])

  const changePassword = (next: string) => {
    setPassword(next)
    setErrorMessage(null)
  }

  const exportKey = async () => {
    if (!input.selected) return
    setExporting(true)
    setErrorMessage(null)
    try {
      const response: unknown = await chrome.runtime.sendMessage(
        buildExportPrivateKeyMessage({
          walletId: input.walletId,
          accountId: input.accountId,
          chainId: input.selected.chain.id,
          password,
          family: input.selected.chain.family,
          bitcoinAddressType: input.bitcoinAddressType
        })
      )
      const parsed = readExportPrivateKeyResult(response, input.selected.chain.family)
      if (!parsed.ok) {
        throw new Error(
          parsed.kind === 'invalid'
            ? t('account.invalidExport')
            : (parsed.message ?? t('account.exportFailed'))
        )
      }
      setPrivateKey(parsed.privateKey)
      setFormat(parsed.format)
      setPassword('')
      setVisible(false)
    } catch (reason) {
      setErrorMessage(getPrivateKeyExportErrorMessage(reason))
    } finally {
      setExporting(false)
    }
  }

  const manageNearKeys = async () => {
    if (
      !canManageNearKeys({
        family: input.selected?.chain.family,
        password,
        walletId: input.walletId,
        accountId: input.accountId
      })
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
        setErrorMessage(privateKeyManageErrorMessage(verified.messageKey))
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
    clearError,
    submitFooter,
    copyToClipboard,
    showToast,
    copiedKey
  }
}
