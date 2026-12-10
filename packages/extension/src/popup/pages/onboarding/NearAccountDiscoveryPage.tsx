import { useEffect, useMemo, useRef, useState } from 'react'
import { InlineError } from '@/popup/components/common/InlineError'
import { Button } from '../../components/ui/button'
import { BalanceSkeleton } from '@/popup/components/ui/skeleton'
import { PageHeader } from '../../components/common/PageHeader'
import { cn } from '@/lib/utils'
import { useNavigate } from '../../provider/Router'
import { useOnboardingStore } from '@/store/onboarding-store'
import { useWalletStore } from '@/store/wallet-store'
import { getDefaultImportNetworkFamilies } from '@/core/wallet/account-network-selection'
import { availableSoftwareAccountFamilies } from '@/popup/services/account-network-selection-client'
import { zcashWalletRuntimeClient } from '@/popup/services/zcash-wallet-runtime-client'
import { NearAccountKindSelector } from '@/popup/components/near/NearAccountKindSelector'
import {
  defaultNearDiscoverySelection,
  nearDiscoveryRowView,
  nextNearDiscoverySelection,
  type NearAccountKind,
  type NearDiscoveryAccount,
  type NearDiscoveryBalanceView
} from '@/popup/components/near/near-account-ui-model'
import { useOnboardingTranslation } from '@/popup/components/onboarding/useOnboardingTranslation'
import { ImportZcashHistorySheet } from '@/popup/components/onboarding/ImportZcashHistorySheet'
import {
  nearImportInitialAccountKind,
  type NearImportIntent,
  type NearImportPreviewCandidate
} from '@/core/chains/near/mnemonic-import'
import type { SoftwareWalletAddressPreviewResult } from '@/background/software-wallet-provisioning'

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
  const network = useWalletStore(state => state.currentNetwork)
  const kindTouched = useRef(false)
  const selectionTouched = useRef(false)
  const [kind, setKind] = useState<NearAccountKind>(() =>
    nearImportInitialAccountKind(
      namedCandidateCount(useOnboardingStore.getState().nearImportPreview)
    )
  )
  const [selectedAccountIds, setSelectedAccountIds] = useState<readonly string[]>(() =>
    defaultNearDiscoverySelection(discoveryOptions(useOnboardingStore.getState().nearImportPreview))
  )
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
  const options = discoveryOptions(nearImportPreview)
  const previewReady = nearRow !== undefined && !loading && !failed
  const choosingAccounts = previewReady && accounts.length > 0
  const createNamed = previewReady && accounts.length === 0 && network === 'mainnet'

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
    selectionTouched.current = false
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
        if (!selectionTouched.current) {
          setSelectedAccountIds(defaultNearDiscoverySelection(discoveryOptions(preview)))
        }
        if (!kindTouched.current) {
          const row = preview.addresses.find(item => item.family === 'near')
          setKind(nearImportInitialAccountKind(row?.nearCandidates?.length ?? 0))
        }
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

  const selectedAccount = options.find(
    account => !account.alreadyImported && selectedAccountIds.includes(account.accountId)
  )

  useEffect(() => {
    if (previewReady && accounts.length === 0 && network !== 'mainnet' && kind === 'named') {
      setKind('implicit')
    }
  }, [accounts.length, kind, network, previewReady])

  const finish = (intent: NearImportIntent) => {
    setNearAccountKind(intent.type === 'implicit' ? 'implicit' : 'named')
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
        {loading && accounts.length === 0 && !failed ? (
          <p role="status" className="text-sm text-muted">
            {t('loading')}
          </p>
        ) : null}
        {failed ? (
          <div className="mt-4 space-y-3">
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
        ) : null}
        {choosingAccounts ? (
          <MnemonicNearAccountChoices
            accounts={options}
            selectedAccountIds={selectedAccountIds}
            truncated={nearRow?.nearCandidatesTruncated === true}
            onSelectedAccountIdsChange={accountIds => {
              selectionTouched.current = true
              setSelectedAccountIds(accountIds)
            }}
            onRetryBalance={() => setAttempt(value => value + 1)}
          />
        ) : null}
        {!failed && !loading && accounts.length === 0 ? (
          <NearAccountKindSelector
            value={kind}
            onChange={next => {
              kindTouched.current = true
              setKind(next)
            }}
            disabled={isLoading}
            kinds={network === 'mainnet' ? ['named', 'implicit'] : ['implicit']}
            implicitAddress={nearRow?.address}
          />
        ) : null}
      </div>
      <div className="page-footer">
        <Button
          onClick={() => {
            if (choosingAccounts) {
              if (!selectedAccount) return
              if (selectedAccount.kind === 'implicit') {
                finish({
                  type: 'implicit',
                  mlDsaFullAccess: selectedAccount.mlDsaFullAccess
                })
                return
              }
              finish({
                type: 'discovered',
                accountId: selectedAccount.accountId,
                mlDsaFullAccess: selectedAccount.mlDsaFullAccess
              })
              return
            }
            if (kind === 'implicit') {
              finish({
                type: 'implicit',
                mlDsaFullAccess: nearRow?.nearImplicitMlDsaFullAccess === true
              })
              return
            }
            if (!createNamed) return
            finish({ type: 'create-named' })
          }}
          disabled={
            isLoading ||
            loading ||
            failed ||
            (choosingAccounts && !selectedAccount) ||
            (!choosingAccounts && kind === 'named' && !createNamed)
          }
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

function MnemonicNearAccountChoices({
  accounts,
  selectedAccountIds,
  truncated,
  onSelectedAccountIdsChange,
  onRetryBalance
}: {
  readonly accounts: readonly DiscoveryAccount[]
  readonly selectedAccountIds: readonly string[]
  readonly truncated: boolean
  readonly onSelectedAccountIdsChange: (accountIds: readonly string[]) => void
  readonly onRetryBalance: () => void
}) {
  const { t } = useOnboardingTranslation()
  return (
    <div className="space-y-3">
      <div role="radiogroup" aria-label={t('nearDiscoveryAccounts')} className="space-y-1.5">
        {accounts.map(account => {
          const row = nearDiscoveryRowView(account)
          const selected =
            !account.alreadyImported && selectedAccountIds.includes(account.accountId)
          const title = account.kind === 'named' ? account.accountId : t('nearImplicitAccount')
          return (
            <div
              key={account.accountId}
              className={cn(
                'w-full rounded-xl border px-3 text-left transition-colors',
                row.disabled ? 'cursor-not-allowed opacity-50' : 'hover:border-muted',
                selected && !row.disabled ? 'border-primary bg-primary/5' : 'border-border bg-card'
              )}
            >
              <button
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={row.disabled}
                className="flex min-h-14 w-full items-center gap-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                onClick={() => {
                  const next = nextNearDiscoverySelection('single', selectedAccountIds, account)
                  if (next !== selectedAccountIds) onSelectedAccountIdsChange(next)
                }}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'flex size-4 shrink-0 items-center justify-center rounded-full border-2',
                    selected ? 'border-primary' : 'border-muted'
                  )}
                >
                  {selected && <span className="size-2 rounded-full bg-primary" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-2 text-xs">
                    <span
                      className="min-w-0 truncate font-medium text-foreground"
                      title={account.accountId}
                    >
                      {title}
                    </span>
                    <MnemonicNearBalance balance={row.balance} />
                  </span>
                  <span
                    className="mt-0.5 block font-mono text-xs text-muted"
                    title={account.accountId}
                  >
                    {middleNearAccountId(account.accountId)}
                  </span>
                </span>
              </button>
              {row.balance.status === 'error' && (
                <InlineError
                  className="mt-1"
                  message={t('nearBalanceUnavailable')}
                  retryLabel={t('retry')}
                  onRetry={onRetryBalance}
                />
              )}
            </div>
          )
        })}
      </div>
      {truncated && <p className="text-xs text-muted">{t('nearDiscoveryTruncated')}</p>}
    </div>
  )
}

function MnemonicNearBalance({ balance }: { readonly balance: NearDiscoveryBalanceView }) {
  const { t } = useOnboardingTranslation()
  if (balance.status === 'added') {
    return <span className="shrink-0 text-xs text-muted">{t('nearAdded')}</span>
  }
  if (balance.status === 'loading') return <BalanceSkeleton />
  if (balance.status === 'error') {
    return (
      <span className="shrink-0 text-xs text-muted" aria-hidden="true">
        —
      </span>
    )
  }
  return <span className="shrink-0 text-xs text-muted">{balance.text}</span>
}

function middleNearAccountId(accountId: string): string {
  const head = 12
  const tail = 10
  if (accountId.length <= head + tail) return accountId
  return `${accountId.slice(0, head)}…${accountId.slice(-tail)}`
}

function discoveryOptions(
  preview: SoftwareWalletAddressPreviewResult | null
): readonly DiscoveryAccount[] {
  if (preview === null || preview.status === 'duplicate') return []
  const row = preview.addresses.find(item => item.family === 'near')
  const named = (row?.nearCandidates ?? []).map(toDiscoveryAccount)
  if (!row || named.length === 0 || named.some(account => account.accountId === row.address)) {
    return named
  }
  const balance = row.nearImplicitBalanceYocto
  const known = typeof balance === 'string'
  return [
    ...named,
    {
      accountId: row.address,
      kind: 'implicit',
      balanceYocto: known ? balance : null,
      keySchemes: [],
      fullAccess: false,
      alreadyImported: false,
      balanceState: known ? 'ready' : 'error',
      mlDsaFullAccess: row.nearImplicitMlDsaFullAccess === true
    }
  ]
}

function namedCandidateCount(preview: SoftwareWalletAddressPreviewResult | null): number {
  if (preview === null || preview.status === 'duplicate') return 0
  return preview.addresses.find(item => item.family === 'near')?.nearCandidates?.length ?? 0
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
