import { useEffect, useReducer, useRef, useState } from 'react'
import { suggestNearAccountName } from '@/core/chains/near/account-name'
import {
  NEAR_NAME_AVAILABILITY_DEBOUNCE_MS,
  ONBOARDING_CONGRATULATIONS_PATH,
  nearNamedAccountFinishPath,
  nearNamedAvailabilityAccountId
} from '@/core/chains/near/mnemonic-create'
import {
  clearNearImportAccountPage,
  implicitNearImportBlocked,
  nearImportContinueIntent,
  readNearImportAccountPage
} from '@/core/chains/near/mnemonic-import'
import { formatSortAddress } from '@/lib/format'
import { cn } from '@/lib/utils'
import { InlineError } from '@/popup/components/common/InlineError'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { NearNamedAccountForm } from '@/popup/components/near/NearNamedAccountForm'
import {
  nearAccountNamePrefixValidation,
  nearImportPageAction,
  nearImportPageButtonKey,
  nearImportPageView,
  nearNamedAccountErrorView,
  type NearDiscoveryBalanceView,
  type NearImportPageSelection
} from '@/popup/components/near/near-account-ui-model'
import { useOnboardingTranslation } from '@/popup/components/onboarding/useOnboardingTranslation'
import { Button } from '@/popup/components/ui/button'
import { Skeleton } from '@/popup/components/ui/skeleton'
import { useNavigate } from '@/popup/provider/Router'
import { zcashWalletRuntimeClient } from '@/popup/services/zcash-wallet-runtime-client'
import { useOnboardingStore } from '@/store/onboarding-store'
import { useWalletStore } from '@/store/wallet-store'

import {
  requestNearImportAccountCommit,
  requestNearImportAccountDiscover,
  requestNearImportAccountDiscoverPhrase,
  type NearImportAccountPageData,
  type NearImportExistingAccount
} from './near-import-account-client'
import {
  namedAccountCreationView,
  nearNamedAccountAbandonMessage,
  nearNamedAccountCheckMessage,
  nearNamedAccountCreateMessage,
  nearNamedAccountStatusMessage,
  requestNearNamedAccount,
  requestNearNamedAccountNameAvailable,
  type NearNamedAccountMessageScope
} from './near-named-account-client'
import {
  INITIAL_NEAR_NAMED_ACCOUNT_FORM,
  reduceNearNamedAccountForm
} from './near-named-account-state'

const STATUS_POLL_MS = 1_000

function randomNearAccountNameBytes(size: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(size))
}

export function NearImportAccountPage({ deferred = false }: { readonly deferred?: boolean }) {
  const { t } = useOnboardingTranslation()
  const { replace } = useNavigate()
  const [form, dispatch] = useReducer(reduceNearNamedAccountForm, INITIAL_NEAR_NAMED_ACCOUNT_FORM)
  const [data, setData] = useState<NearImportAccountPageData | null>(null)
  const [selection, setSelection] = useState<NearImportPageSelection | null>(null)
  const [failed, setFailed] = useState(false)
  const [ready, setReady] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [walletCommitted, setWalletCommitted] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const scope = useRef<NearNamedAccountMessageScope | null>(null)
  const wordCount = useRef<12 | 24 | null>(null)
  const left = useRef(false)
  const seededName = useRef(false)

  const adoptExistingAccount = async (owner: NearImportExistingAccount) => {
    await zcashWalletRuntimeClient.switchAccount(owner.walletId, owner.accountId)
    useOnboardingStore.getState().reset()
    await clearNearImportAccountPage().catch(() => undefined)
    if (left.current) return
    left.current = true
    replace(ONBOARDING_CONGRATULATIONS_PATH)
  }

  const finish = async () => {
    if (left.current) return
    left.current = true
    await clearNearImportAccountPage().catch(() => undefined)
    const current = scope.current
    const account = current
      ? useWalletStore
          .getState()
          .getWallet(current.walletId)
          ?.accounts.find(item => item.id === current.accountId)
      : undefined
    const accountIndex = account?.derivationIndex
    const path =
      useOnboardingStore.getState().flowMode === 'addWallet'
        ? '/'
        : nearNamedAccountFinishPath(typeof accountIndex === 'number' ? accountIndex : 0)
    replace(path)
  }

  useEffect(() => {
    let cancelled = false
    const importIndexZero = async (
      discovered: NearImportAccountPageData,
      mlDsaFullAccess: boolean
    ) => {
      if (cancelled || left.current) return
      if (deferred) {
        const store = useOnboardingStore.getState()
        store.setNearImportIntent({ type: 'implicit', mlDsaFullAccess })
        const path =
          store.flowMode === 'addWallet'
            ? await store.addImportedWallet()
            : await store.importWallet()
        if (cancelled || left.current) return
        if (!path) {
          setData(discovered)
          setFailed(true)
          setReady(true)
          return
        }
        left.current = true
        replace(path)
        return
      }
      const current = scope.current
      const count = wordCount.current
      if (!current || !count) {
        setData(null)
        setFailed(true)
        setReady(true)
        return
      }
      const result = await requestNearImportAccountCommit({
        walletId: current.walletId,
        accountId: current.accountId,
        wordCount: count,
        selection: 'implicit',
        nearAccountId: discovered.implicitAddress,
        mlDsaFullAccess
      })
      if (cancelled || left.current) return
      if (result === 'committed') {
        await finish()
        return
      }
      setData(discovered)
      setFailed(true)
      setReady(true)
    }
    const applyDiscovery = async (discovered: NearImportAccountPageData) => {
      if (cancelled || left.current) return
      const view = pageView(discovered)
      const intent = nearImportContinueIntent({
        network: discovered.network,
        namedCandidateCount: discovered.namedAccounts.length,
        boundImplicitCandidateCount: discovered.boundImplicitAccounts.length,
        mlDsaFullAccess: discovered.implicitMlDsaFullAccess === true
      })
      const implicitRow = view.rows.find(row => row.selection.type === 'implicit')
      if (intent.type === 'implicit' && implicitRow && !implicitRow.disabled) {
        await importIndexZero(discovered, intent.mlDsaFullAccess === true)
        return
      }
      if (discovered.existingAccount && view.rows.every(row => row.disabled)) {
        await adoptExistingAccount(discovered.existingAccount)
        return
      }
      setData(discovered)
      setFailed(false)
      setSelection(current =>
        current && view.rows.some(row => !row.disabled && sameSelection(row.selection, current))
          ? current
          : view.defaultSelection
      )
      setReady(true)
    }
    void (async () => {
      if (deferred) {
        const onboarding = useOnboardingStore.getState()
        const count = onboarding.mnemonicWordCount
        if ((count !== 12 && count !== 24) || onboarding.importedSeedPhrase.trim().length === 0) {
          if (!cancelled) {
            setData(null)
            setFailed(true)
            setReady(true)
          }
          return
        }
        wordCount.current = count
        const discovered = await requestNearImportAccountDiscoverPhrase({
          mnemonic: onboarding.importedSeedPhrase,
          wordCount: count
        })
        if (cancelled || left.current) return
        if (!discovered) {
          setData(null)
          setFailed(true)
          setReady(true)
          return
        }
        await applyDiscovery(discovered)
        return
      }
      const marker = await readNearImportAccountPage()
      const wallet = useWalletStore.getState()
      const walletId = wallet.currentWalletId
      const record = walletId ? wallet.getWallet(walletId) : undefined
      const account =
        record?.accounts.find(item => item.derivationIndex === 0) ?? record?.accounts[0]
      if (!marker) {
        if (!cancelled) void finish()
        return
      }
      if (!walletId || !account) {
        if (!cancelled) {
          setData(null)
          setFailed(true)
          setReady(true)
        }
        return
      }
      scope.current = { walletId, accountId: account.id }
      wordCount.current = marker.wordCount
      const discovered = await requestNearImportAccountDiscover({
        walletId,
        accountId: account.id,
        wordCount: marker.wordCount
      })
      if (cancelled || left.current) return
      if (!discovered) {
        setData(null)
        setFailed(true)
        setReady(true)
        return
      }
      await applyDiscovery(discovered)
    })().catch(() => {
      if (!cancelled && !left.current) {
        setData(null)
        setFailed(true)
        setReady(true)
      }
    })
    return () => {
      cancelled = true
    }
  }, [attempt, deferred, replace])

  useEffect(() => {
    if (!ready || (form.phase !== 'creating' && form.phase !== 'confirming')) return
    let cancelled = false
    const timer = window.setInterval(() => {
      const current = scope.current
      if (!current) return
      void requestNearNamedAccount(nearNamedAccountStatusMessage(current))
        .then(result => {
          if (cancelled || left.current) return
          const view = namedAccountCreationView(result)
          if (view.type === 'success') void finish()
          else if (view.type === 'confirming') dispatch({ type: 'confirming' })
          else if (view.type === 'failure') dispatch({ type: 'failure', error: view.error })
        })
        .catch(() => {
          if (!cancelled && !left.current) dispatch({ type: 'failure', error: 'unavailable' })
        })
    }, STATUS_POLL_MS)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [form.phase, ready, replace])

  useEffect(() => {
    if (!ready || !data || seededName.current || form.phase !== 'idle') return
    if (!pageView(data).showCreateNamed) return
    seededName.current = true
    if (form.namePrefix.length === 0) {
      dispatch({ type: 'prefix', namePrefix: suggestNearAccountName(randomNearAccountNameBytes) })
    }
  }, [ready, data, form.phase, form.namePrefix])

  useEffect(() => {
    if (!ready || form.phase !== 'idle' || selection?.type !== 'create-named') return
    const accountId = nearNamedAvailabilityAccountId(form.namePrefix)
    const current = scope.current
    if (!accountId || (!current && !deferred)) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      dispatch({ type: 'checking' })
      const request = current
        ? requestNearNamedAccount(
            nearNamedAccountCheckMessage({ ...current, nearAccountId: accountId })
          )
        : requestNearNamedAccountNameAvailable(accountId)
      void request
        .then(result => {
          if (controller.signal.aborted || left.current) return
          if (result.status === 'created') {
            if (current) void finish()
            return
          }
          if (result.status === 'available') dispatch({ type: 'available' })
          else if (result.status === 'taken') dispatch({ type: 'taken' })
          else dispatch({ type: 'check-unavailable' })
        })
        .catch(() => {
          if (!controller.signal.aborted && !left.current) dispatch({ type: 'check-unavailable' })
        })
    }, NEAR_NAME_AVAILABILITY_DEBOUNCE_MS)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [deferred, form.namePrefix, form.phase, ready, selection])

  const view = data ? pageView(data) : null
  const selectedRow =
    view && selection
      ? (view.rows.find(row => sameSelection(row.selection, selection)) ?? null)
      : null
  const action =
    data && selection && selectedRow && !selectedRow.disabled
      ? nearImportPageAction({
          selection,
          implicitExists: data.implicitExists,
          implicitBalanceReady:
            data.implicitBalanceYocto !== null && data.implicitMlDsaFullAccess !== null
        })
      : null
  const busy = submitting || form.phase !== 'idle'
  const errorView = nearNamedAccountErrorView(form.error, form.availability)

  const suggestName = () => {
    if (form.phase !== 'idle') return
    dispatch({ type: 'prefix', namePrefix: suggestNearAccountName(randomNearAccountNameBytes) })
  }

  const settleNamedImport = async (result: Awaited<ReturnType<typeof requestNearNamedAccount>>) => {
    if (left.current) return
    const creation = namedAccountCreationView(result)
    if (creation.type === 'success') {
      await finish()
      return
    }
    if (creation.type === 'confirming') dispatch({ type: 'confirming' })
    else if (creation.type === 'failure') dispatch({ type: 'failure', error: creation.error })
    else dispatch({ type: 'idle' })
  }

  const sendNamedImportCreate = (current: NearNamedAccountMessageScope, nearAccountId: string) => {
    void requestNearNamedAccount(nearNamedAccountCreateMessage({ ...current, nearAccountId }))
      .then(result => settleNamedImport(result))
      .catch(() => {
        if (!left.current) dispatch({ type: 'failure', error: 'unavailable' })
      })
  }

  const provisionDeferredNamedImport = async (nearAccountId: string) => {
    try {
      const store = useOnboardingStore.getState()
      store.setNearImportIntent({ type: 'create-named' })
      const path =
        store.flowMode === 'addWallet'
          ? await store.addImportedWallet()
          : await store.importWallet()
      if (left.current) return
      if (!path) {
        dispatch({ type: 'failure', error: 'unavailable' })
        return
      }
      setWalletCommitted(true)
      const wallet = useWalletStore.getState()
      const walletId = wallet.currentWalletId
      const record = walletId ? wallet.getWallet(walletId) : undefined
      const account =
        record?.accounts.find(item => item.derivationIndex === 0) ?? record?.accounts[0]
      if (!walletId || !account) {
        dispatch({ type: 'failure', error: 'unavailable' })
        return
      }
      const current = { walletId, accountId: account.id }
      scope.current = current
      sendNamedImportCreate(current, nearAccountId)
    } catch {
      if (!left.current) dispatch({ type: 'failure', error: 'unavailable' })
    }
  }

  const createNamed = () => {
    const nearAccountId = nearNamedAvailabilityAccountId(form.namePrefix)
    if (!nearAccountId || form.phase !== 'idle' || busy) return
    if (!scope.current) {
      if (!deferred) return
      dispatch({ type: 'creating' })
      void provisionDeferredNamedImport(nearAccountId)
      return
    }
    dispatch({ type: 'creating' })
    sendNamedImportCreate(scope.current, nearAccountId)
  }

  const confirmDeferredImport = async () => {
    const page = data
    const chosen = selection
    const count = wordCount.current
    if (!page || !chosen || !count || !action || action === 'create-named' || busy) return
    const phrase = useOnboardingStore.getState().importedSeedPhrase
    if (phrase.trim().length === 0) {
      dispatch({ type: 'failure', error: 'unavailable' })
      return
    }
    setSubmitting(true)
    try {
      const fresh = await requestNearImportAccountDiscoverPhrase({
        mnemonic: phrase,
        wordCount: count
      })
      if (left.current) return
      if (!fresh) {
        dispatch({ type: 'failure', error: 'unavailable' })
        return
      }
      if (
        chosen.type === 'implicit' &&
        implicitNearImportBlocked({
          exists: fresh.implicitExists,
          ed25519FullAccess: fresh.implicitEd25519FullAccess === true
        })
      ) {
        const next = pageView(fresh)
        setData(fresh)
        setSelection(current =>
          current && next.rows.some(row => !row.disabled && sameSelection(row.selection, current))
            ? current
            : next.defaultSelection
        )
        return
      }
      const store = useOnboardingStore.getState()
      if (chosen.type === 'named' || chosen.type === 'bound-implicit') {
        const accounts = chosen.type === 'named' ? fresh.namedAccounts : fresh.boundImplicitAccounts
        const account = accounts.find(item => item.accountId === chosen.accountId)
        if (!account || account.alreadyImported || account.accountId === fresh.implicitAddress) {
          if (account?.alreadyImported && fresh.existingAccount) {
            await adoptExistingAccount(fresh.existingAccount)
            return
          }
          dispatch({ type: 'failure', error: 'unavailable' })
          return
        }
        store.setNearImportIntent({
          type: 'discovered',
          accountId: chosen.accountId,
          mlDsaFullAccess: account.mlDsaFullAccess
        })
      } else {
        if (fresh.implicitAlreadyImported && fresh.existingAccount) {
          await adoptExistingAccount(fresh.existingAccount)
          return
        }
        store.setNearImportIntent({
          type: 'implicit',
          mlDsaFullAccess: fresh.implicitMlDsaFullAccess === true
        })
      }
      const path =
        store.flowMode === 'addWallet'
          ? await store.addImportedWallet()
          : await store.importWallet()
      if (left.current) return
      if (!path) {
        dispatch({ type: 'failure', error: 'unavailable' })
        return
      }
      setWalletCommitted(true)
      replace(path)
    } catch {
      if (!left.current) dispatch({ type: 'failure', error: 'unavailable' })
    } finally {
      if (!left.current) setSubmitting(false)
    }
  }

  const continueSelection = () => {
    if (deferred) {
      void confirmDeferredImport()
      return
    }
    const current = scope.current
    const page = data
    const chosen = selection
    const count = wordCount.current
    if (
      !current ||
      !page ||
      !chosen ||
      !count ||
      !action ||
      action === 'create-named' ||
      chosen.type === 'create-named' ||
      busy
    ) {
      return
    }
    if (chosen.type === 'implicit' && page.implicitMlDsaFullAccess === null) return
    setSubmitting(true)
    dispatch({ type: 'idle' })
    // Testnet cannot register a name, and its implicit import does not post a
    // create transaction. A missing implicit address still rewrites the saved keys.
    const task =
      action === 'start-implicit' && page.network === 'mainnet'
        ? requestNearNamedAccount(nearNamedAccountAbandonMessage(current)).then(result =>
            result.status === 'abandoned' || result.status === 'unsupported'
              ? 'committed'
              : 'unavailable'
          )
        : requestNearImportAccountCommit({
            walletId: current.walletId,
            accountId: current.accountId,
            wordCount: count,
            selection: chosen.type,
            nearAccountId: chosen.type === 'implicit' ? page.implicitAddress : chosen.accountId,
            mlDsaFullAccess:
              chosen.type === 'implicit'
                ? page.implicitMlDsaFullAccess === true
                : chosen.type === 'named'
                  ? page.namedAccounts.find(account => account.accountId === chosen.accountId)
                      ?.mlDsaFullAccess === true
                  : page.boundImplicitAccounts.find(
                      account => account.accountId === chosen.accountId
                    )?.mlDsaFullAccess === true
          })
    void task
      .then(async result => {
        if (left.current) return
        if (result === 'committed') {
          await finish()
          return
        }
        dispatch({ type: 'failure', error: 'unavailable' })
      })
      .catch(() => {
        if (!left.current) dispatch({ type: 'failure', error: 'unavailable' })
      })
      .finally(() => {
        if (!left.current) setSubmitting(false)
      })
  }

  const choices = view ? (
    <div className="mb-5">
      <div role="radiogroup" aria-label={t('nearAccountKindLabel')} className="grid gap-3">
        {view.rows.map(row => {
          const selected = selection !== null && sameSelection(row.selection, selection)
          const title = row.labelKey !== null ? t(row.labelKey) : (row.accountId ?? '')
          const address =
            row.selection.type === 'implicit' || row.selection.type === 'bound-implicit'
              ? row.accountId
              : null
          const hintInside = row.hintKey !== null
          return (
            <div
              key={selectionKey(row.selection)}
              className={cn(hintInside && 'rounded-lg border border-white/10 bg-card px-4 py-3')}
            >
              <button
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={busy || row.disabled}
                onClick={() => {
                  if (!row.disabled) setSelection(row.selection)
                }}
                className={cn(
                  'flex min-h-12 w-full items-center gap-3 text-left transition-colors',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
                  'disabled:cursor-not-allowed disabled:opacity-50',
                  hintInside
                    ? 'bg-transparent p-0 text-muted'
                    : cn(
                        'rounded-lg border px-4 py-3',
                        selected
                          ? 'border-primary bg-primary/10 text-foreground'
                          : 'border-white/10 bg-card text-muted hover:bg-accent'
                      )
                )}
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
                  <span className="flex items-center justify-between gap-3">
                    <span
                      className={cn(
                        'block truncate text-sm',
                        selected ? 'font-medium' : 'font-normal'
                      )}
                      title={row.accountId ?? title}
                    >
                      {title}
                    </span>
                    {row.balance && <RowBalance balance={row.balance} />}
                  </span>
                  {address && (
                    <span className="mt-0.5 block truncate font-mono text-xs" title={address}>
                      {formatSortAddress(address)}
                    </span>
                  )}
                </span>
              </button>
              {row.hintKey && <p className="mt-2 text-xs text-danger">{t(row.hintKey)}</p>}
              {row.balance?.status === 'error' && (
                <InlineError
                  className="mt-1"
                  message={t('nearBalanceUnavailable')}
                  retryLabel={t('retry')}
                  onRetry={() => setAttempt(value => value + 1)}
                />
              )}
            </div>
          )
        })}
      </div>
      {view.truncated && <p className="mt-3 text-xs text-muted">{t('nearDiscoveryTruncated')}</p>}
      {view.showPrivateKeyImportWarning && (
        <p className="mt-3 rounded-lg border border-warning/25 bg-warning-surface px-3 py-2 text-xs leading-4 text-warning">
          {t('nearMnemonicPrivateKeyImportWarning')}
        </p>
      )}
    </div>
  ) : null

  return (
    <div className="page-container">
      <PageHeader
        title={t('nearAccountKindLabel')}
        showBack={deferred && !walletCommitted}
        backDisabled={busy}
      />
      {!ready && <NearImportAccountSkeleton />}
      {ready && failed && (
        <div className="page-content">
          <InlineError
            message={t('addressesFailed')}
            retryLabel={t('retry')}
            onRetry={() => {
              setFailed(false)
              setReady(false)
              setAttempt(value => value + 1)
            }}
          />
        </div>
      )}
      {ready && data && selection?.type === 'create-named' && (
        <NearNamedAccountForm
          namePrefix={form.namePrefix}
          validation={nearAccountNamePrefixValidation(form.namePrefix)}
          availability={form.availability}
          phase={form.phase}
          error={form.error}
          canAbandon={false}
          leading={choices}
          onNamePrefixChange={namePrefix => dispatch({ type: 'prefix', namePrefix })}
          onSuggestName={suggestName}
          onSubmit={createNamed}
          onRetry={createNamed}
          onAbandon={() => undefined}
        />
      )}
      {ready && data && selection?.type !== 'create-named' && (
        <>
          <div className="page-content">
            {choices}
            {errorView && (
              <InlineError
                message={t(errorView.messageKey)}
                retryLabel={t('retry')}
                onRetry={errorView.retry ? continueSelection : undefined}
              />
            )}
          </div>
          <div className="page-footer">
            <Button
              type="button"
              className="h-[45px] w-full"
              disabled={busy || action === null}
              isLoading={busy}
              onClick={continueSelection}
            >
              {t(action ? nearImportPageButtonKey(action) : 'continue')}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}

function NearImportAccountSkeleton() {
  return (
    <>
      <div className="page-content" role="status" aria-label="Loading NEAR accounts">
        <div className="mb-5 grid gap-3">
          <div className="flex min-h-12 items-center gap-3 rounded-lg border border-white/10 px-4 py-3">
            <Skeleton className="size-4 shrink-0 rounded-full" />
            <Skeleton className="h-3.5 w-48" />
          </div>
          <div className="flex min-h-12 items-center gap-3 rounded-lg border border-white/10 px-4 py-3">
            <Skeleton className="size-4 shrink-0 rounded-full" />
            <span className="min-w-0 flex-1">
              <span className="flex items-center justify-between gap-3">
                <Skeleton className="h-3.5 w-40" />
                <Skeleton className="h-3 w-14" />
              </span>
              <Skeleton className="mt-0.5 h-3 w-28" />
            </span>
          </div>
        </div>
        <Skeleton className="mb-2 h-3.5 w-24" />
        <Skeleton className="h-[45px] w-full rounded-md" />
      </div>
      <div className="page-footer">
        <Skeleton className="h-[45px] w-full rounded-md" />
      </div>
    </>
  )
}

function pageView(data: NearImportAccountPageData) {
  return nearImportPageView({
    network: data.network,
    implicitAddress: data.implicitAddress,
    implicitExists: data.implicitExists,
    implicitBalanceYocto: data.implicitBalanceYocto,
    implicitBalanceState: data.implicitBalanceYocto === null ? 'error' : 'ready',
    implicitAlreadyImported: data.implicitAlreadyImported,
    implicitEd25519FullAccess: data.implicitEd25519FullAccess,
    truncated: data.truncated,
    namedAccounts: data.namedAccounts.map(account => ({
      accountId: account.accountId,
      balanceYocto: account.balanceYocto,
      alreadyImported: account.alreadyImported,
      balanceState: account.balanceYocto === null ? 'error' : 'ready'
    })),
    boundImplicitAccounts: data.boundImplicitAccounts.map(account => ({
      accountId: account.accountId,
      balanceYocto: account.balanceYocto,
      alreadyImported: account.alreadyImported,
      balanceState: account.balanceYocto === null ? 'error' : 'ready'
    }))
  })
}

function RowBalance({ balance }: { readonly balance: NearDiscoveryBalanceView }) {
  const { t } = useOnboardingTranslation()
  if (balance.status === 'added') {
    return <span className="shrink-0 text-xs text-muted">{t('nearAdded')}</span>
  }
  if (balance.status === 'loading' || balance.status === 'error') {
    return (
      <span className="shrink-0 text-xs text-muted" aria-hidden="true">
        —
      </span>
    )
  }
  return <span className="shrink-0 text-xs text-muted">{balance.text}</span>
}

function sameSelection(left: NearImportPageSelection, right: NearImportPageSelection): boolean {
  if (left.type !== right.type) return false
  if (left.type === 'named' && right.type === 'named') return left.accountId === right.accountId
  if (left.type === 'bound-implicit' && right.type === 'bound-implicit') {
    return left.accountId === right.accountId
  }
  return true
}

function selectionKey(selection: NearImportPageSelection): string {
  if (selection.type === 'named') return `named:${selection.accountId}`
  if (selection.type === 'bound-implicit') return `bound-implicit:${selection.accountId}`
  return selection.type
}
