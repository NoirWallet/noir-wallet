import { useEffect, useMemo, useState } from 'react'
import { Button } from '../../components/ui/button'
import { PageHeader } from '../../components/common/PageHeader'
import { useNavigate } from '../../provider/Router'
import { useOnboardingStore } from '@/store/onboarding-store'
import { getDefaultImportNetworkFamilies } from '@/core/wallet/account-network-selection'
import { availableSoftwareAccountFamilies } from '@/popup/services/account-network-selection-client'
import { zcashWalletRuntimeClient } from '@/popup/services/zcash-wallet-runtime-client'
import { NearAccountDiscoveryList } from '@/popup/components/near/NearAccountDiscoveryList'
import { NearAccountKindSelector } from '@/popup/components/near/NearAccountKindSelector'
import type {
  NearAccountKind,
  NearDiscoveryAccount
} from '@/popup/components/near/near-account-ui-model'
import { useOnboardingTranslation } from '@/popup/components/onboarding/useOnboardingTranslation'
import { ImportZcashHistorySheet } from '@/popup/components/onboarding/ImportZcashHistorySheet'
import type {
  NearImportIntent,
  NearImportPreviewCandidate
} from '@/core/chains/near/mnemonic-import'

type DiscoveryAccount = NearDiscoveryAccount & { readonly mlDsaFullAccess: boolean }

export function NearAccountDiscoveryPage() {
  const { t } = useOnboardingTranslation()
  const { navigate, replace } = useNavigate()
  const {
    flowMode,
    importedSeedPhrase,
    mnemonicWordCount,
    selectedNetworkFamilies,
    nearImportPreview,
    setNearImportPreview,
    setNearAccountKind,
    setNearImportIntent,
    addImportedWallet,
    isLoading
  } = useOnboardingStore()
  const [kind, setKind] = useState<NearAccountKind>('named')
  const [selectedAccountIds, setSelectedAccountIds] = useState<readonly string[]>([])
  const [loading, setLoading] = useState(nearImportPreview === null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [historyOpen, setHistoryOpen] = useState(false)
  const selected = useMemo(
    () =>
      selectedNetworkFamilies ??
      getDefaultImportNetworkFamilies(mnemonicWordCount, availableSoftwareAccountFamilies()),
    [mnemonicWordCount, selectedNetworkFamilies]
  )
  const nearRow = nearImportPreview?.addresses.find(preview => preview.family === 'near')
  const accounts = (nearRow?.nearCandidates ?? []).map(toDiscoveryAccount)

  useEffect(() => {
    if (!importedSeedPhrase) replace('/onboarding/import')
    else if (!selected.includes('near')) replace('/onboarding/import-accounts')
  }, [importedSeedPhrase, replace, selected])

  useEffect(() => {
    if (!importedSeedPhrase || !selected.includes('near')) return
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
  }, [attempt, importedSeedPhrase, selected, setNearImportPreview])

  const selectedAccount = accounts.find(
    account => !account.alreadyImported && selectedAccountIds.includes(account.accountId)
  )

  const finish = (intent: NearImportIntent) => {
    if (intent.type === 'discovered') setNearAccountKind('named')
    setNearImportIntent(intent)
    if (selected.includes('zcash')) {
      setHistoryOpen(true)
      return
    }
    if (flowMode === 'addWallet') {
      void addImportedWallet().then(path => {
        if (path) replace(path)
      })
      return
    }
    navigate('/onboarding/import-password')
  }

  return (
    <div className="page-container">
      <PageHeader title={t('nearAccountKindLabel')} showBack />
      <div className="page-content px-4 pb-5 pt-4">
        <NearAccountKindSelector value={kind} onChange={setKind} disabled={isLoading} />
        {kind === 'named' && (
          <div className="mt-4">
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
            ) : accounts.length > 0 ? (
              <NearAccountDiscoveryList
                mode="single"
                accounts={accounts}
                selectedAccountIds={selectedAccountIds}
                onSelectedAccountIdsChange={setSelectedAccountIds}
                truncated={nearRow?.nearCandidatesTruncated === true}
                onRetryBalance={() => setAttempt(value => value + 1)}
                onCreateNamedAccount={() => undefined}
                onUseImplicitAccount={() => undefined}
              />
            ) : null}
          </div>
        )}
      </div>
      <div className="page-footer">
        <Button
          onClick={() => {
            if (kind === 'implicit') {
              finish({ type: 'implicit' })
              return
            }
            if (!selectedAccount) return
            finish({
              type: 'discovered',
              accountId: selectedAccount.accountId,
              mlDsaFullAccess: selectedAccount.mlDsaFullAccess
            })
          }}
          disabled={isLoading || loading || (kind === 'named' && (!selectedAccount || failed))}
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
