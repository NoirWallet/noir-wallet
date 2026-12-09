import { useEffect, useMemo, useState } from 'react'
import { Button } from '../../components/ui/button'
import { PageHeader } from '../../components/common/PageHeader'
import { useNavigate } from '../../provider/Router'
import { useOnboardingStore } from '@/store/onboarding-store'
import { getDefaultImportNetworkFamilies } from '@/core/wallet/account-network-selection'
import { availableSoftwareAccountFamilies } from '@/popup/services/account-network-selection-client'
import { zcashWalletRuntimeClient } from '@/popup/services/zcash-wallet-runtime-client'
import { NearAccountDiscoveryList } from '@/popup/components/near/NearAccountDiscoveryList'
import type { NearDiscoveryAccount } from '@/popup/components/near/near-account-ui-model'
import { useOnboardingTranslation } from '@/popup/components/onboarding/useOnboardingTranslation'
import { DEFAULT_NETWORK, initializeRuntimeNetwork } from '@/lib/runtime-network'
import type { NearImportPreviewCandidate } from '@/core/chains/near/mnemonic-import'

type DiscoveryAccount = NearDiscoveryAccount & { readonly mlDsaFullAccess: boolean }

export function NearAccountDiscoveryPage() {
  const { t } = useOnboardingTranslation()
  const { navigate, replace } = useNavigate()
  const {
    importedSeedPhrase,
    mnemonicWordCount,
    selectedNetworkFamilies,
    nearAccountKind,
    nearImportPreview,
    setNearImportPreview,
    setNearImportIntent
  } = useOnboardingStore()
  const [networkMode, setNetworkMode] = useState(DEFAULT_NETWORK)
  const [selectedAccountIds, setSelectedAccountIds] = useState<readonly string[]>([])
  const [loading, setLoading] = useState(nearImportPreview === null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const selected = useMemo(
    () =>
      selectedNetworkFamilies ??
      getDefaultImportNetworkFamilies(mnemonicWordCount, availableSoftwareAccountFamilies()),
    [mnemonicWordCount, selectedNetworkFamilies]
  )
  const nearRow = nearImportPreview?.addresses.find(preview => preview.family === 'near')
  const accounts = (nearRow?.nearCandidates ?? []).map(toDiscoveryAccount)

  useEffect(() => {
    void initializeRuntimeNetwork().then(setNetworkMode)
  }, [])

  useEffect(() => {
    if (!importedSeedPhrase) replace('/onboarding/import')
    else if (!selected.includes('near') || nearAccountKind !== 'named') {
      replace('/onboarding/import-accounts')
    }
  }, [importedSeedPhrase, nearAccountKind, replace, selected])

  useEffect(() => {
    if (!importedSeedPhrase || !selected.includes('near') || nearAccountKind !== 'named') return
    if (attempt === 0 && useOnboardingStore.getState().nearImportPreview) {
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    setFailed(false)
    void zcashWalletRuntimeClient
      .previewSoftwareWalletAddresses({
        mnemonic: importedSeedPhrase,
        selectedNetworkFamilies: selected
      })
      .then(preview => {
        if (cancelled) return
        if (preview.status === 'duplicate') {
          setFailed(true)
          return
        }
        setNearImportPreview(preview)
        setSelectedAccountIds([])
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [
    attempt,
    importedSeedPhrase,
    nearAccountKind,
    selected,
    setNearImportPreview
  ])

  const selectedAccount = accounts.find(
    account => !account.alreadyImported && selectedAccountIds.includes(account.accountId)
  )

  return (
    <div className="page-container">
      <PageHeader title={t('nearDiscoveryAccounts')} showBack />
      <div className="page-content px-4 pb-5 pt-4">
        {failed ? (
          <div className="space-y-3">
            <p role="alert" className="text-sm text-destructive">
              {t('addressesFailed')}
            </p>
            <Button
              type="button"
              variant="link"
              className="h-auto px-0"
              onClick={() => setAttempt(value => value + 1)}
            >
              {t('retry')}
            </Button>
          </div>
        ) : loading && accounts.length === 0 ? null : (
          <NearAccountDiscoveryList
            mode="single"
            accounts={accounts}
            selectedAccountIds={selectedAccountIds}
            onSelectedAccountIdsChange={setSelectedAccountIds}
            truncated={nearRow?.nearCandidatesTruncated === true}
            emptyState={{
              flow: 'mnemonic',
              keyScheme: 'ed25519',
              networkMode
            }}
            onRetryBalance={() => setAttempt(value => value + 1)}
            onCreateNamedAccount={() => {
              setNearImportIntent({ type: 'create-named' })
              navigate('/onboarding/import-accounts')
            }}
            onUseImplicitAccount={() => {
              setNearImportIntent({ type: 'implicit' })
              navigate('/onboarding/import-accounts')
            }}
          />
        )}
      </div>
      {accounts.length > 0 && (
        <div className="page-footer">
          <Button
            onClick={() => {
              if (!selectedAccount) return
              setNearImportIntent({
                type: 'discovered',
                accountId: selectedAccount.accountId,
                mlDsaFullAccess: selectedAccount.mlDsaFullAccess
              })
              navigate('/onboarding/import-accounts')
            }}
            disabled={!selectedAccount || loading}
            className="h-[45px] w-full"
          >
            {t('continue')}
          </Button>
        </div>
      )}
    </div>
  )
}

function toDiscoveryAccount(candidate: NearImportPreviewCandidate): DiscoveryAccount {
  return {
    accountId: candidate.accountId,
    kind: candidate.kind,
    balanceYocto: candidate.balanceYocto,
    keySchemes: candidate.keySchemes,
    fullAccess: candidate.fullAccess,
    alreadyImported: candidate.alreadyImported,
    balanceState: candidate.balanceYocto === null ? 'error' : 'ready',
    mlDsaFullAccess: candidate.mlDsaFullAccess
  }
}
