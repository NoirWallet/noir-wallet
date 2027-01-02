import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '../../components/ui/button'
import { PageHeader } from '../../components/common/PageHeader'
import { useNavigate } from '../../provider/Router'
import { useOnboardingStore } from '@/store/onboarding-store'
import { importOnboardingWallet } from '@/services/wallet/onboarding'
import { getDefaultImportNetworkFamilies } from '@/core/wallet/account-network-selection'
import {
  isSoftwareAccountPathFamily,
  softwareAccountPath
} from '@/core/wallet/software-account-path'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { availableSoftwareAccountFamilies } from '@/services/account/account-network-selection-client'
import { AccountNetworkFamilyChoices } from '@/popup/components/account/AccountNetworkFamilyChoices'
import { useTranslation } from '@/i18n'
import { DEFAULT_ACCOUNT_NAME } from '@/core/wallet/account-name'
import { importAccountsDuplicatePreview } from '@/popup/components/near/near-account-ui-model'
import { ImportZcashHistorySheet } from '@/popup/components/onboarding/ImportZcashHistorySheet'
import { InlineError } from '@/popup/components/common/InlineError'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import { nearMnemonicImportOpensAccountPage } from '@/core/chains/near/mnemonic-import'
import { NEAR_NAMED_ACCOUNT_PATH } from '@/core/chains/near/mnemonic-create'
import type { AccountNetworkFamily } from '@/core/wallet/account-network-selection'
import type { SoftwareWalletAddressPreview } from '@/core/wallet/software-wallet-preview'
import { Checkbox } from '../../components/ui/checkbox'

export function ImportAccounts() {
  const { t } = useTranslation()
  const { navigate, replace } = useNavigate()
  const {
    flowMode,
    importedSeedPhrase,
    mnemonicWordCount,
    accountName,
    selectedNetworkFamilies,
    setSelectedNetworkFamilies,
    setNearAccountKind,
    setNearImportIntent,
    nearImportPreview,
    setNearImportPreview,
    isLoading,
    error
  } = useOnboardingStore()
  const availableFamilies = useMemo(() => availableSoftwareAccountFamilies(), [])
  const pathPreviews = useMemo(() => {
    const network = DEFAULT_NETWORK === 'testnet' ? 'testnet' : 'mainnet'
    const previews: Partial<Record<AccountNetworkFamily, string>> = {}
    for (const family of availableFamilies) {
      if (!isSoftwareAccountPathFamily(family)) continue
      previews[family] = softwareAccountPath(family, network, 0)
    }
    return previews
  }, [availableFamilies])
  const [historyOpen, setHistoryOpen] = useState(false)
  const [addressPreviews, setAddressPreviews] = useState<
    Partial<Record<AccountNetworkFamily, string>>
  >({})
  const [addressesLoading, setAddressesLoading] = useState(false)
  const [previewFailed, setPreviewFailed] = useState(false)
  const [previewAttempt, setPreviewAttempt] = useState(0)
  const supplementedNear = useRef(false)
  const selected =
    selectedNetworkFamilies ?? getDefaultImportNetworkFamilies(mnemonicWordCount, availableFamilies)
  const previousSelection = useRef(selected)
  const nearChecked = selected.includes('near')
  const nearPreview = nearImportPreview?.addresses.find(preview => preview.family === 'near')
  const nearPreviewReady = !nearChecked || (nearPreview !== undefined && !previewFailed)

  useEffect(() => {
    if (!importedSeedPhrase) replace('/onboarding/import')
  }, [importedSeedPhrase, replace])

  useEffect(() => {
    supplementedNear.current = false
  }, [previewAttempt])

  useEffect(() => {
    if (!importedSeedPhrase) return
    const hasNear = nearImportPreview?.addresses.some(preview => preview.family === 'near') === true
    if (nearImportPreview && (hasNear || !nearChecked)) {
      setAddressPreviews(firstAddressByFamily(nearImportPreview.addresses))
      setAddressesLoading(false)
      setPreviewFailed(false)
      return
    }
    if (supplementedNear.current) {
      setAddressesLoading(false)
      return
    }
    let cancelled = false
    setAddressPreviews({})
    setAddressesLoading(true)
    setPreviewFailed(false)
    void zcashWalletRuntimeClient
      .previewSoftwareWalletAddresses({
        mnemonic: importedSeedPhrase,
        selectedNetworkFamilies: availableFamilies
      })
      .then(preview => {
        if (cancelled) return
        supplementedNear.current = true
        setNearImportPreview(preview)
        setAddressPreviews(firstAddressByFamily(preview.addresses))
      })
      .catch(() => {
        if (!cancelled) {
          supplementedNear.current = true
          setPreviewFailed(true)
        }
      })
      .finally(() => {
        if (!cancelled) setAddressesLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [
    importedSeedPhrase,
    availableFamilies,
    nearChecked,
    nearImportPreview,
    previewAttempt,
    setNearImportPreview
  ])

  const duplicatePreview = importAccountsDuplicatePreview({
    matched: nearImportPreview?.matchingWallet != null,
    nearAccountId: nearImportPreview?.matchingWallet?.nearAccountId ?? null,
    nearAddress: addressPreviews.near ?? null
  })
  const displayedAddressPreviews =
    duplicatePreview.continueBlocked && duplicatePreview.nearAddress
      ? { ...addressPreviews, near: duplicatePreview.nearAddress }
      : addressPreviews

  const handleContinue = async () => {
    if (selected.length === 0 || !nearPreviewReady || addressesLoading) return
    if (duplicatePreview.continueBlocked) return
    setSelectedNetworkFamilies(selected)
    if (nearChecked) setNearAccountKind('named')
    const intent = nearChecked ? ({ type: 'pending' } as const) : null
    setNearImportIntent(intent)
    const opensNearPage = nearMnemonicImportOpensAccountPage({
      nearSelected: nearChecked,
      intent
    })
    if (selected.includes('zcash')) {
      setHistoryOpen(true)
      return
    }
    if (flowMode === 'addWallet') {
      if (opensNearPage) {
        navigate(NEAR_NAMED_ACCOUNT_PATH)
        return
      }
      const path = await importOnboardingWallet('addWallet', t)
      if (path) replace(path)
      return
    }
    navigate('/onboarding/import-password')
  }

  return (
    <div className="page-container">
      <PageHeader title={t('onboarding.importAccounts')} showBack backDisabled={isLoading} />
      <div className="page-content min-w-0 px-4 pb-5 !pt-3">
        <p className="mb-1.5 px-1 text-sm leading-5 text-muted">{t('onboarding.foundAccount')}</p>
        <label className="mb-3.5 flex min-h-[46px] cursor-pointer items-center justify-between gap-3 rounded-lg bg-popover px-4">
          <span className="text-base font-medium">
            {t(
              selected.length > 0 ? 'onboarding.accountSelected' : 'onboarding.noAccountsSelected'
            )}
          </span>
          <Checkbox
            aria-label={t('onboarding.selectAccount')}
            checked={selected.length > 0}
            disabled={isLoading}
            onCheckedChange={checked => {
              if (checked) {
                setSelectedNetworkFamilies(
                  previousSelection.current.length > 0
                    ? previousSelection.current
                    : getDefaultImportNetworkFamilies(mnemonicWordCount, availableFamilies)
                )
              } else {
                previousSelection.current = selected
                setSelectedNetworkFamilies([])
              }
            }}
            className="size-5 rounded-md data-[state=checked]:border-foreground data-[state=checked]:bg-foreground data-[state=checked]:text-background"
          />
        </label>
        <div className="rounded-lg bg-popover px-4 py-4">
          {duplicatePreview.showAccountTitle && (
            <h1 className="truncate text-base font-medium">
              {accountName.trim() || DEFAULT_ACCOUNT_NAME}
            </h1>
          )}
          <div className={duplicatePreview.showAccountTitle ? 'mt-3' : undefined}>
            <AccountNetworkFamilyChoices
              availableFamilies={availableFamilies}
              selectedFamilies={selected}
              onChange={setSelectedNetworkFamilies}
              disabled={isLoading}
              addressPreviews={displayedAddressPreviews}
              pathPreviews={pathPreviews}
              addressesLoading={addressesLoading}
              hideMissingAddressPreviews
            />
            {nearImportPreview?.matchingWallet && (
              <p className="mt-3 break-all rounded-lg border border-warning/25 bg-warning-surface px-3 py-2 text-xs leading-4 text-warning">
                {t('onboarding.nearMnemonicAlreadyUsed', {
                  wallet: nearImportPreview.matchingWallet.walletName
                })}
              </p>
            )}
            {previewFailed && (
              <InlineError
                message={t('onboarding.addressesFailed')}
                retryLabel={t('common.retry')}
                onRetry={() => setPreviewAttempt(attempt => attempt + 1)}
                className="mt-3"
              />
            )}
          </div>
        </div>
      </div>
      <div className="page-footer">
        {selected.includes('zcash') && (
          <p className="mb-2 text-xs text-muted">{t('onboarding.zcashBirthdayLookupPrivacy')}</p>
        )}
        {error && (
          <p role="alert" className="mb-2 text-sm text-destructive">
            {error}
          </p>
        )}
        <Button
          size="wallet"
          onClick={() => void handleContinue()}
          disabled={
            isLoading ||
            selected.length === 0 ||
            addressesLoading ||
            !nearPreviewReady ||
            duplicatePreview.continueBlocked
          }
          isLoading={isLoading}
          className="h-[45px] w-full"
        >
          {t('onboarding.continue')}
        </Button>
      </div>
      {historyOpen && <ImportZcashHistorySheet onClose={() => setHistoryOpen(false)} />}
    </div>
  )
}

function firstAddressByFamily(
  addresses: readonly SoftwareWalletAddressPreview[]
): Partial<Record<AccountNetworkFamily, string>> {
  const previews: Partial<Record<AccountNetworkFamily, string>> = {}
  for (const preview of addresses) {
    if (previews[preview.family] === undefined) previews[preview.family] = preview.address
  }
  return previews
}
