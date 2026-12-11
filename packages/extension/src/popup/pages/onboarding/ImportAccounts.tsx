import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '../../components/ui/button'
import { PageHeader } from '../../components/common/PageHeader'
import { useNavigate } from '../../provider/Router'
import { useOnboardingStore } from '@/store/onboarding-store'
import { getDefaultImportNetworkFamilies } from '@/core/wallet/account-network-selection'
import { availableSoftwareAccountFamilies } from '@/popup/services/account-network-selection-client'
import { AccountNetworkFamilyChoices } from '@/popup/components/account/AccountNetworkFamilyChoices'
import { useOnboardingTranslation } from '@/popup/components/onboarding/useOnboardingTranslation'
import { DEFAULT_ACCOUNT_NAME } from '@/core/wallet/account-name'
import { ImportZcashHistorySheet } from '@/popup/components/onboarding/ImportZcashHistorySheet'
import { InlineError } from '@/popup/components/common/InlineError'
import { zcashWalletRuntimeClient } from '@/popup/services/zcash-wallet-runtime-client'
import {
  nearImportContinueIntent,
  nearImportDisplayedAddress,
  nearMnemonicImportOpensAccountPage
} from '@/core/chains/near/mnemonic-import'
import { NEAR_NAMED_ACCOUNT_PATH } from '@/core/chains/near/mnemonic-create'
import { useWalletStore } from '@/store/wallet-store'
import type { AccountNetworkFamily } from '@/core/wallet/account-network-selection'
import type { SoftwareWalletAddressPreview } from '@/background/software-wallet-provisioning'
import { Checkbox } from '../../components/ui/checkbox'

export function ImportAccounts() {
  const { t, errorText } = useOnboardingTranslation()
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
    addImportedWallet,
    isLoading,
    error
  } = useOnboardingStore()
  const network = useWalletStore(state => state.currentNetwork)
  const availableFamilies = useMemo(() => availableSoftwareAccountFamilies(), [])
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
        if (preview.status === 'duplicate') {
          setPreviewFailed(true)
          return
        }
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

  const handleContinue = async () => {
    if (selected.length === 0 || !nearPreviewReady || addressesLoading) return
    setSelectedNetworkFamilies(selected)
    const intent = nearChecked
      ? nearImportContinueIntent({
          network: network === 'mainnet' ? 'mainnet' : 'testnet',
          namedCandidateCount: nearPreview?.nearCandidates?.length ?? 0,
          mlDsaFullAccess: nearPreview?.nearImplicitMlDsaFullAccess === true
        })
      : null
    if (intent) {
      setNearAccountKind(intent.type === 'implicit' ? 'implicit' : 'named')
    }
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
      const path = await addImportedWallet()
      if (path) replace(path)
      return
    }
    navigate('/onboarding/import-password')
  }

  return (
    <div className="page-container">
      <PageHeader title={t('importAccounts')} showBack backDisabled={isLoading} />
      <div className="page-content min-w-0 px-4 pb-5 !pt-3">
        <p className="mb-1.5 px-1 text-sm leading-5 text-muted">{t('foundAccount')}</p>
        <label className="mb-3.5 flex min-h-[46px] cursor-pointer items-center justify-between gap-3 rounded-lg bg-popover px-4">
          <span className="text-base font-medium">
            {t(selected.length > 0 ? 'accountSelected' : 'noAccountsSelected')}
          </span>
          <Checkbox
            aria-label={t('selectAccount')}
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
          <h1 className="truncate text-base font-medium">
            {accountName.trim() || DEFAULT_ACCOUNT_NAME}
          </h1>
          <div className="mt-3">
            <AccountNetworkFamilyChoices
              availableFamilies={availableFamilies}
              selectedFamilies={selected}
              onChange={setSelectedNetworkFamilies}
              disabled={isLoading}
              addressPreviews={addressPreviews}
              addressesLoading={addressesLoading}
              hideMissingAddressPreviews
            />
            {previewFailed && (
              <InlineError
                message={t('addressesFailed')}
                retryLabel={t('retry')}
                onRetry={() => setPreviewAttempt(attempt => attempt + 1)}
                className="mt-3"
              />
            )}
          </div>
        </div>
      </div>
      <div className="page-footer">
        {error && (
          <p role="alert" className="mb-2 text-sm text-destructive">
            {errorText(error, 'importFailed')}
          </p>
        )}
        <Button
          size="wallet"
          onClick={() => void handleContinue()}
          disabled={isLoading || selected.length === 0 || addressesLoading || !nearPreviewReady}
          isLoading={isLoading}
          className="h-[45px] w-full"
        >
          {t('continue')}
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
    if (preview.family === 'near') {
      const shown = nearImportDisplayedAddress({
        candidates: preview.nearCandidates ?? [],
        implicitAddress: preview.address
      })
      if (shown) previews.near = shown
      continue
    }
    if (previews[preview.family] === undefined) previews[preview.family] = preview.address
  }
  return previews
}
