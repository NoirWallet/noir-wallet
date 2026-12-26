import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from '@/i18n'
import { getResponseErrorMessage } from '@/lib/errors'
import { ONBOARDING_CONGRATULATIONS_PATH } from '@/core/chains/near/mnemonic-create'
import {
  detectPrivateKeyImport,
  selectPrivateKeyImportDetection,
  type PrivateKeyImportChainFamily
} from '@/core/keyring/application/private-key-import-detection'
import {
  defaultNearDiscoverySelection,
  nearPrivateKeyOpenTarget,
  resolvePrivateKeyNearImport
} from '@/popup/components/near/near-account-ui-model'
import { useNavigate } from '@/popup/provider/Router'
import { privateKeyNearImportMessages } from '@/popup/services/private-key-near-import'
import type { PrivateKeyAddressPreview } from '@/popup/services/private-key-preview'
import { zcashWalletRuntimeClient } from '@/popup/services/zcash-wallet-runtime-client'
import { useWalletStore } from '@/store/wallet-store'
import { AVAILABLE_FAMILIES, AVAILABLE_FAMILY_SET, familyPresentation } from '../utils/families'
import {
  buildPrivateKeyImportMessage,
  importFooterDisabled,
  isSuccessfulRuntimeResponse
} from '../utils/import'
import { keepSelectableAccounts } from '../utils/near'
import { buildPrivateKeyPreviewMessage, readPrivateKeyPreview } from '../utils/preview'

export function useImport() {
  const { t } = useTranslation()
  const { replace, goBack } = useNavigate()
  const networkMode = useWalletStore(state =>
    state.currentNetwork === 'testnet' ? ('testnet' as const) : ('mainnet' as const)
  )
  const [privateKey, setPrivateKey] = useState('')
  const [displayName, setDisplayName] = useState('Imported EVM Wallet')
  const [nameEdited, setNameEdited] = useState(false)
  const [familyOverride, setFamilyOverride] = useState<PrivateKeyImportChainFamily | null>(null)
  const [showFamilyPicker, setShowFamilyPicker] = useState(false)
  const [visible, setVisible] = useState(false)
  const [preview, setPreview] = useState<PrivateKeyAddressPreview | null>(null)
  const [selectedAccountIds, setSelectedAccountIds] = useState<readonly string[]>([])
  const [previewing, setPreviewing] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const detection = useMemo(
    () => selectPrivateKeyImportDetection(detectPrivateKeyImport(privateKey), AVAILABLE_FAMILIES),
    [privateKey]
  )
  const chainFamily = familyOverride ?? detection?.chainFamily ?? null
  const presentation = familyPresentation(chainFamily)

  useEffect(() => {
    if (!nameEdited && presentation) setDisplayName(presentation.defaultName)
  }, [nameEdited, presentation])

  const changePrivateKey = (value: string) => {
    setPrivateKey(value)
    setFamilyOverride(null)
    setShowFamilyPicker(false)
    setPreview(null)
    setSelectedAccountIds([])
    setError(null)
  }

  const changeDisplayName = (value: string) => {
    setDisplayName(value)
    setNameEdited(true)
  }

  const chooseFamily = (family: PrivateKeyImportChainFamily) => {
    if (!AVAILABLE_FAMILY_SET.has(family)) return
    setFamilyOverride(family)
    setPreview(null)
    setSelectedAccountIds([])
    setShowFamilyPicker(false)
    setError(null)
  }

  const loadPreview = async (): Promise<PrivateKeyAddressPreview> => {
    if (!chainFamily || !AVAILABLE_FAMILY_SET.has(chainFamily)) {
      throw new Error(t('account.previewFailed'))
    }
    const response: unknown = await chrome.runtime.sendMessage(
      buildPrivateKeyPreviewMessage({
        privateKey: privateKey.trim(),
        chainFamily
      })
    )
    return readPrivateKeyPreview(response, chainFamily, {
      failed: t('account.previewFailed'),
      mismatch: t('account.previewMismatch')
    })
  }

  const previewKey = async () => {
    setPreviewing(true)
    setError(null)
    try {
      const nextPreview = await loadPreview()
      setPreview(nextPreview)
      setSelectedAccountIds(
        defaultNearDiscoverySelection(nextPreview.nearDiscovery?.accounts ?? [])
      )
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('account.previewFailed'))
    } finally {
      setPreviewing(false)
    }
  }

  const refreshNearPreview = () => {
    void loadPreview()
      .then(nextPreview => {
        setPreview(nextPreview)
        setSelectedAccountIds(current => keepSelectableAccounts(nextPreview, current))
      })
      .catch(reason => {
        setError(reason instanceof Error ? reason.message : t('account.previewFailed'))
      })
  }

  const importNearAccounts = async (accountIds: readonly string[]) => {
    if (!chainFamily || accountIds.length === 0) return
    setSubmitting(true)
    setError(null)
    const messages = privateKeyNearImportMessages({
      privateKey: privateKey.trim(),
      accountIds
    })
    let imported = 0
    let failure: string | null = null
    try {
      for (const message of messages) {
        const response: unknown = await chrome.runtime.sendMessage(message)
        if (!isSuccessfulRuntimeResponse(response)) {
          failure = getResponseErrorMessage(response) ?? t('account.importFailed')
          break
        }
        imported += 1
      }
      if (failure === null) {
        setPrivateKey('')
        replace('/')
        return
      }
      setError(failure)
      if (imported > 0) {
        const nextPreview = await loadPreview()
        setPreview(nextPreview)
        setSelectedAccountIds(current => keepSelectableAccounts(nextPreview, current))
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('account.importFailed'))
    } finally {
      setSubmitting(false)
    }
  }

  const submit = async () => {
    if (!chainFamily || !AVAILABLE_FAMILY_SET.has(chainFamily)) return
    if (preview?.nearDiscovery) {
      const selected = preview.nearDiscovery.accounts.filter(account =>
        selectedAccountIds.includes(account.accountId)
      )
      const resolution = resolvePrivateKeyNearImport(selected)
      if (resolution.type === 'adopt') {
        setSubmitting(true)
        setError(null)
        try {
          await zcashWalletRuntimeClient.switchAccount(resolution.walletId, resolution.accountId)
          setPrivateKey('')
          replace(ONBOARDING_CONGRATULATIONS_PATH)
        } catch (reason) {
          setError(reason instanceof Error ? reason.message : t('account.switchFailed'))
        } finally {
          setSubmitting(false)
        }
        return
      }
      if (resolution.type === 'empty') {
        setError('This account is already imported')
        return
      }
      await importNearAccounts(resolution.accountIds)
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      const response: unknown = await chrome.runtime.sendMessage(
        buildPrivateKeyImportMessage({
          privateKey: privateKey.trim(),
          chainFamily,
          displayName: displayName.trim()
        })
      )
      if (!isSuccessfulRuntimeResponse(response)) {
        throw new Error(getResponseErrorMessage(response) ?? t('account.importFailed'))
      }
      setPrivateKey('')
      replace('/')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('account.importFailed'))
    } finally {
      setSubmitting(false)
    }
  }

  const showingNearAccounts = preview?.nearDiscovery !== undefined
  const openTarget = preview?.nearDiscovery
    ? nearPrivateKeyOpenTarget(preview.nearDiscovery.accounts)
    : null

  const openImportedAccount = async () => {
    if (!openTarget || submitting) return
    setSubmitting(true)
    setError(null)
    try {
      await zcashWalletRuntimeClient.switchAccount(openTarget.walletId, openTarget.accountId)
      setPrivateKey('')
      replace('/')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('account.switchFailed'))
    } finally {
      setSubmitting(false)
    }
  }

  const returnToPrivateKey = () => {
    setPreview(null)
    setSelectedAccountIds([])
    setError(null)
  }

  const changePreviewFamily = () => {
    setPreview(null)
    setShowFamilyPicker(true)
  }

  const useImplicitAccount = () => {
    const implicitAccountId = preview?.nearDiscovery?.implicitAccountId
    if (!implicitAccountId) return
    void importNearAccounts([implicitAccountId])
  }

  return {
    privateKey,
    displayName,
    visible,
    preview,
    selectedAccountIds,
    previewing,
    submitting,
    error,
    detection,
    chainFamily,
    familyOverride,
    showFamilyPicker,
    networkMode,
    showingNearAccounts,
    openTarget,
    footerDisabled: importFooterDisabled({
      privateKey,
      chainFamily,
      previewing,
      submitting,
      preview,
      displayName,
      selectedAccountIds
    }),
    goBack,
    changePrivateKey,
    changeDisplayName,
    setVisible,
    setShowFamilyPicker,
    setSelectedAccountIds,
    chooseFamily,
    previewKey,
    submit,
    refreshNearPreview,
    useImplicitAccount,
    openImportedAccount,
    returnToPrivateKey,
    changePreviewFamily
  }
}
