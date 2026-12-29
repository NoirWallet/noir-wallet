import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { suggestNearAccountName } from '@/core/chains/near/account-name'
import {
  clearNearImportAccountPage,
  nearMnemonicImportOpensAccountPage,
  readNearImportAccountPage
} from '@/core/chains/near/mnemonic-import'
import {
  NEAR_NAME_AVAILABILITY_DEBOUNCE_MS,
  nearMnemonicCreateOpensAccountPage,
  nearNamedAccountFinishPath,
  nearNamedAvailabilityAccountId,
  readNearNamedAccountScope,
  stageNearChainOpened
} from '@/core/chains/near/mnemonic-create'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { NearAccountKindSelector } from '@/popup/components/near/NearAccountKindSelector'
import { NearNamedAccountForm } from '@/popup/components/near/NearNamedAccountForm'
import {
  nearAccountNamePrefixValidation,
  nearCalculatedImplicitAddress,
  nearNamedAccountErrorText,
  nearNamedAccountErrorView,
  type NearAccountKind
} from '@/popup/components/near/near-account-ui-model'
import { Button } from '@/popup/components/ui/button'
import { useTranslation } from '@/i18n'
import { useLocation, useNavigate } from '@/popup/provider/Router'
import { parseNearChoiceQuery } from '@/core/chains/near/near-choice-entry'
import {
  accountNetworkFamiliesWithoutSelection,
  type AccountNetworkFamily
} from '@/core/wallet/account-network-selection'
import { accountNetworksClient } from '@/popup/services/account-networks-client'
import { zcashWalletRuntimeClient } from '@/popup/services/zcash-wallet-runtime-client'
import { useOnboardingStore } from '@/store/onboarding-store'
import { useWalletStore } from '@/store/wallet-store'
import { NearImportAccountPage } from './NearImportAccountPage'
import { nearOpenPageDecision, type NearOpenPageWrite } from './near-open-page-decision'
import {
  nearOnboardingSkipDisabled,
  nearOnboardingSkipVisible,
  type NearOnboardingSkipEntry
} from '@/core/chains/near/near-onboarding-skip'
import { persistNearOnboardingSkip } from './near-onboarding-skip-persist'
import {
  namedAccountCreationView,
  nearAccountNamePrefix,
  nearNamedAccountAbandonMessage,
  nearNamedAccountCheckMessage,
  nearNamedAccountCreateMessage,
  nearNamedAccountStatusMessage,
  readRecoverableNamedAccount,
  requestNearChainOpenAbort,
  requestNearChainOpenPhrase,
  requestNearImplicitAccountCreate,
  requestNearNamedAccount,
  requestNearNamedAccountNameAvailable,
  requestNearNamedMlDsaDelete,
  type NearNamedAccountMessageScope
} from './near-named-account-client'
import {
  INITIAL_NEAR_NAMED_ACCOUNT_FORM,
  nearNamedAccountCreationFailureSticks,
  reduceNearNamedAccountForm
} from './near-named-account-state'

const STATUS_POLL_MS = 1_000

function randomNearAccountNameBytes(size: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(size))
}

async function loadCreatePageImplicitAddress(
  deferred: boolean,
  scope: NearNamedAccountMessageScope | null
): Promise<string | null> {
  if (deferred) {
    const phrase = useOnboardingStore.getState().seedPhrase
    if (phrase.length === 0) return null
    const preview = await zcashWalletRuntimeClient.previewSoftwareWalletAddresses({
      mnemonic: phrase.join(' '),
      selectedNetworkFamilies: ['near']
    })
    if (preview.status !== 'ready') return null
    return nearCalculatedImplicitAddress(
      preview.addresses.filter(item => item.family === 'near').map(item => item.address)
    )
  }
  const catalog = await accountNetworksClient.getCatalog({ deriveMissingAddresses: false })
  const account =
    catalog?.accounts.find(
      item =>
        scope !== null && item.walletId === scope.walletId && item.accountId === scope.accountId
    ) ?? catalog?.accounts.find(item => item.active)
  const near = account?.networks.find(network => network.chain.family === 'near')
  if (!near) return null
  return nearCalculatedImplicitAddress(
    near.addresses.filter(item => item.scheme === 'near').map(item => item.value),
    near.privateExecutionAddress
  )
}

function NearWalletCreateAccountPage({ deferred = false }: { readonly deferred?: boolean }) {
  const { t } = useTranslation()
  const { replace, goBack } = useNavigate()
  const location = useLocation()
  const [form, dispatch] = useReducer(reduceNearNamedAccountForm, INITIAL_NEAR_NAMED_ACCOUNT_FORM)
  const [kind, setKind] = useState<NearAccountKind>('named')
  const [implicitAddress, setImplicitAddress] = useState<string | null>(null)
  const [chainCreated, setChainCreated] = useState(false)
  const [localWrite, setLocalWrite] = useState<NearOpenPageWrite>('idle')
  const [commitCreated, setCommitCreated] = useState(false)
  const [skipping, setSkipping] = useState(false)
  const phraseInMemory = useOnboardingStore(state => state.seedPhrase.length > 0)
  const onboardingFamilies = useOnboardingStore(state => state.selectedNetworkFamilies)
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const wallets = useWalletStore(state => state.wallets)
  const scope = useRef<NearNamedAccountMessageScope | null>(null)
  const left = useRef(false)
  const skippingRef = useRef(false)
  const fromAddAccount = useRef(false)
  const seededName = useRef(false)
  const [ready, setReady] = useReducer((_: boolean, next: boolean) => next, false)

  const finish = () => {
    if (left.current) return
    left.current = true
    void clearNearImportAccountPage().catch(() => undefined)
    const current = scope.current
    const account = current
      ? useWalletStore
          .getState()
          .getWallet(current.walletId)
          ?.accounts.find(item => item.id === current.accountId)
      : undefined
    const accountIndex = account?.derivationIndex
    if (typeof accountIndex === 'number') {
      replace(nearNamedAccountFinishPath(accountIndex))
      return
    }
    replace(fromAddAccount.current ? '/' : nearNamedAccountFinishPath(0))
  }

  useEffect(() => {
    if (deferred) {
      setReady(true)
      return
    }
    let cancelled = false
    void (async () => {
      const recovery = await readRecoverableNamedAccount()
      const requested = readNearNamedAccountScope(location.search)
      const wallet = useWalletStore.getState()
      const walletId = recovery?.walletId ?? requested?.walletId ?? wallet.currentWalletId
      const accountId = recovery?.accountId ?? requested?.accountId ?? wallet.currentAccountId
      fromAddAccount.current =
        recovery === null &&
        requested !== null &&
        requested.walletId === walletId &&
        requested.accountId === accountId
      if (!walletId || !accountId) {
        if (!cancelled) finish()
        return
      }
      const nextScope = { walletId, accountId }
      scope.current = nextScope
      const status = await requestNearNamedAccount(nearNamedAccountStatusMessage(nextScope))
      if (cancelled || left.current) return
      const view = namedAccountCreationView(status)
      if (view.type === 'success') {
        finish()
        return
      }
      if (view.type === 'confirming') dispatch({ type: 'confirming' })
      else if (view.type === 'pending') {
        dispatch({ type: 'resume', namePrefix: nearAccountNamePrefix(view.nearAccountId) })
      } else if (view.type === 'failure')
        dispatch({ type: 'failure', error: view.error, message: view.message })
      if (!cancelled) setReady(true)
    })().catch(() => {
      if (!cancelled && !left.current) {
        dispatch({ type: 'failure', error: 'unavailable' })
        setReady(true)
      }
    })
    return () => {
      cancelled = true
    }
  }, [deferred, location.search, replace])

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
          if (view.type === 'success') finish()
          else if (view.type === 'confirming') dispatch({ type: 'confirming' })
          else if (view.type === 'failure')
            dispatch({ type: 'failure', error: view.error, message: view.message })
        })
        .catch(() => {
          // A failed status read retries on the next tick while create or confirm is in progress.
        })
    }, STATUS_POLL_MS)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [form.phase, ready, replace])

  useEffect(() => {
    if (!ready) return
    let cancelled = false
    void loadCreatePageImplicitAddress(deferred, scope.current)
      .then(address => {
        if (!cancelled && address) setImplicitAddress(address)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [deferred, ready])

  useEffect(() => {
    if (!ready || seededName.current || form.phase !== 'idle') return
    seededName.current = true
    if (form.namePrefix.length === 0) {
      dispatch({ type: 'prefix', namePrefix: suggestNearAccountName(randomNearAccountNameBytes) })
    }
  }, [ready, form.phase, form.namePrefix])

  useEffect(() => {
    if (!ready || form.phase !== 'idle' || kind !== 'named') return
    if (nearNamedAccountCreationFailureSticks(form.error)) return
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
            if (current) finish()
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
  }, [deferred, form.error, form.namePrefix, form.phase, kind, ready])

  const suggestName = () => {
    if (form.phase !== 'idle') return
    dispatch({ type: 'prefix', namePrefix: suggestNearAccountName(randomNearAccountNameBytes) })
  }

  const submit = () => {
    const nearAccountId = nearNamedAvailabilityAccountId(form.namePrefix)
    if (!nearAccountId || form.phase !== 'idle') return
    if (deferred && !scope.current) {
      dispatch({ type: 'creating' })
      void provisionDeferredNamedAccount(nearAccountId)
      return
    }
    const current = scope.current
    if (!current) return
    dispatch({ type: 'creating' })
    void requestNearNamedAccount(nearNamedAccountCreateMessage({ ...current, nearAccountId }))
      .then(result => {
        if (left.current) return
        return settleNamedCreation(result, current)
      })
      .catch(() => {
        if (!left.current) dispatch({ type: 'failure', error: 'unavailable' })
      })
  }

  const pageSurface = deferred ? 'new-wallet' : 'recovery'

  const canLeave = (input: {
    readonly chainCreated: boolean
    readonly write: NearOpenPageWrite
    readonly kind: NearAccountKind
    readonly commitCreated: boolean
  }) =>
    nearOpenPageDecision({
      surface: pageSurface,
      pending: false,
      phraseInMemory,
      ...input
    }).mayLeave

  const rememberWalletScope = (): NearNamedAccountMessageScope | null => {
    const wallet = useWalletStore.getState()
    const walletId = wallet.currentWalletId
    const record = walletId ? wallet.getWallet(walletId) : undefined
    const account = record?.accounts.find(item => item.derivationIndex === 0) ?? record?.accounts[0]
    if (!walletId || !account) return null
    const nextScope = { walletId, accountId: account.id }
    scope.current = nextScope
    return nextScope
  }

  const writeDeferredWallet = async (): Promise<boolean> => {
    const before = useWalletStore.getState().currentWalletId
    let persisted = false
    if (left.current || skippingRef.current) return false
    setLocalWrite('writing')
    try {
      const store = useOnboardingStore.getState()
      await stageNearChainOpened()
      let path =
        store.flowMode === 'addWallet' ? await store.addWallet() : await store.createWallet()
      if (left.current || skippingRef.current) return false
      const after = useWalletStore.getState().currentWalletId
      const wrote = path !== null || (after !== null && after !== before)
      if (!wrote) {
        setLocalWrite('idle')
        dispatch({ type: 'failure', error: 'unavailable' })
        return false
      }
      persisted = true
      if (path === null) {
        await stageNearChainOpened()
        const retry = useOnboardingStore.getState()
        path = retry.flowMode === 'addWallet' ? await retry.addWallet() : await retry.createWallet()
      }
      if (left.current || skippingRef.current) return false
      setLocalWrite('written')
      if (rememberWalletScope() !== null) return true
      dispatch({ type: 'failure', error: 'unavailable' })
      return false
    } catch (error) {
      setLocalWrite(persisted ? 'written' : 'idle')
      throw error
    }
  }

  const provisionDeferredNamedAccount = async (nearAccountId: string) => {
    try {
      const store = useOnboardingStore.getState()
      store.setNearAccountKind('named')
      const phrase = store.seedPhrase.join(' ')
      const opened = await requestNearChainOpenPhrase({
        mnemonic: phrase,
        kind: 'named',
        accountId: nearAccountId
      })
      if (left.current || skippingRef.current) return
      if (opened.status !== 'created') {
        const view = namedAccountCreationView(opened)
        dispatch({
          type: 'failure',
          error: view.type === 'failure' ? view.error : 'unavailable',
          message: view.type === 'failure' ? view.message : undefined
        })
        return
      }
      setChainCreated(true)
      const saved = await writeDeferredWallet()
      if (!saved || left.current || skippingRef.current) return
      const nextScope = scope.current
      if (!nextScope) {
        dispatch({ type: 'failure', error: 'unavailable' })
        return
      }
      const result = await requestNearNamedAccount(
        nearNamedAccountCreateMessage({ ...nextScope, nearAccountId })
      )
      if (left.current) return
      if (result.status === 'created') setCommitCreated(true)
      if (
        result.status === 'created' &&
        canLeave({ chainCreated: true, write: 'written', kind: 'named', commitCreated: true })
      ) {
        finish()
        return
      }
      await settleNamedCreation(result, nextScope)
    } catch {
      if (!left.current) dispatch({ type: 'failure', error: 'unavailable' })
    }
  }

  const settleNamedCreation = async (
    result: Awaited<ReturnType<typeof requestNearNamedAccount>>,
    current: NearNamedAccountMessageScope
  ) => {
    if (result.status === 'abandoned') {
      const status = await requestNearNamedAccount(nearNamedAccountStatusMessage(current))
      if (left.current) return
      const view = namedAccountCreationView(status)
      if (view.type === 'success') {
        finish()
        return
      }
      if (view.type === 'confirming') {
        dispatch({ type: 'confirming' })
        return
      }
      if (view.type === 'pending') {
        dispatch({ type: 'resume', namePrefix: nearAccountNamePrefix(view.nearAccountId) })
        return
      }
      if (view.type === 'failure') {
        dispatch({ type: 'failure', error: view.error, message: view.message })
        return
      }
      dispatch({ type: 'ended' })
      return
    }
    const view = namedAccountCreationView(result)
    if (view.type === 'success') finish()
    else if (view.type === 'confirming') dispatch({ type: 'confirming' })
    else if (view.type === 'failure')
      dispatch({ type: 'failure', error: view.error, message: view.message })
  }

  const confirmDeferredImplicit = () => {
    if (left.current || form.phase !== 'idle') return
    const address = implicitAddress
    if (!address) {
      dispatch({ type: 'failure', error: 'unavailable' })
      return
    }
    dispatch({ type: 'creating' })
    const store = useOnboardingStore.getState()
    store.setNearAccountKind('implicit')
    void (async () => {
      try {
        const opened = await requestNearChainOpenPhrase({
          mnemonic: store.seedPhrase.join(' '),
          kind: 'implicit',
          accountId: address
        })
        if (left.current || skippingRef.current) return
        if (opened.status !== 'created') {
          const view = namedAccountCreationView(opened)
          dispatch({
            type: 'failure',
            error: view.type === 'failure' ? view.error : 'unavailable',
            message: view.type === 'failure' ? view.message : undefined
          })
          return
        }
        setChainCreated(true)
        const saved = await writeDeferredWallet()
        if (!saved || left.current || skippingRef.current) return
        if (
          canLeave({
            chainCreated: true,
            write: 'written',
            kind: 'implicit',
            commitCreated: false
          })
        ) {
          finish()
        }
      } catch {
        if (!left.current) dispatch({ type: 'failure', error: 'unavailable' })
      }
    })()
  }

  const switchExistingToImplicit = () => {
    const current = scope.current
    if (!current || left.current || form.phase !== 'idle') return
    dispatch({ type: 'creating' })
    void (async () => {
      try {
        const cancelled = await requestNearNamedAccount(nearNamedAccountAbandonMessage(current))
        if (left.current) return
        if (cancelled.status !== 'abandoned') {
          dispatch({ type: 'failure', error: 'unavailable' })
          return
        }
        const created = await requestNearImplicitAccountCreate(current)
        if (left.current) return
        if (created.status !== 'created') {
          const view = namedAccountCreationView(created)
          dispatch({
            type: 'failure',
            error: view.type === 'failure' ? view.error : 'unavailable',
            message: view.type === 'failure' ? view.message : undefined
          })
          return
        }
        const dropped = await requestNearNamedMlDsaDelete(current)
        if (left.current) return
        if (dropped.status === 'unavailable') {
          dispatch({ type: 'failure', error: 'unavailable' })
          return
        }
        setChainCreated(true)
        setCommitCreated(true)
        if (
          canLeave({
            chainCreated: true,
            // The page stays a new-wallet surface after the vault write. Leaving
            // still requires that write, which is what made this scope exist.
            write: pageSurface === 'new-wallet' ? 'written' : localWrite,
            kind: 'implicit',
            commitCreated: true
          })
        ) {
          finish()
        }
      } catch {
        if (!left.current) dispatch({ type: 'failure', error: 'unavailable' })
      }
    })()
  }

  const useImplicitAccount = () => {
    if (deferred && !scope.current) confirmDeferredImplicit()
    else switchExistingToImplicit()
  }

  const entry = nearOpenPageDecision({
    surface: pageSurface,
    pending: form.phase === 'confirming',
    phraseInMemory,
    chainCreated,
    write: localWrite,
    kind,
    commitCreated
  })

  const leavePage = () => {
    if (entry.backDisabled || left.current) return
    left.current = true
    void requestNearChainOpenAbort().finally(() => {
      goBack()
    })
  }

  const addAccountScope = readNearNamedAccountScope(location.search)
  const skipEntry: NearOnboardingSkipEntry = deferred
    ? { kind: 'deferred-create' }
    : addAccountScope
      ? { kind: 'choice' }
      : { kind: 'recovery-create' }
  const recoveryScope = skipEntry.kind === 'recovery-create' ? scope.current : null
  const recoveryAccount = recoveryScope
    ? (wallets
        .find(wallet => wallet.id === recoveryScope.walletId)
        ?.accounts.find(item => item.id === recoveryScope.accountId) ?? null)
    : null
  const skipSelected: readonly AccountNetworkFamily[] | null = deferred
    ? onboardingFamilies
    : recoveryAccount
      ? (recoveryAccount.networkSelections?.[currentNetwork] ??
        accountNetworkFamiliesWithoutSelection())
      : null
  const skipVisible = nearOnboardingSkipVisible({ entry: skipEntry, selected: skipSelected })
  const busy = skipping || form.phase !== 'idle'
  const skipDisabled = nearOnboardingSkipDisabled({ write: localWrite, skipping, pending: busy })
  const errorView = nearNamedAccountErrorView(form.error, form.availability, form.message)
  const kindSelector = (
    <div className="mb-5">
      <NearAccountKindSelector
        value={kind}
        onChange={setKind}
        disabled={busy}
        implicitAddress={implicitAddress ?? undefined}
      />
    </div>
  )

  return (
    <div className="page-container">
      <PageHeader
        title={t('onboarding.nearAccountKindLabel')}
        showBack={entry.showBack}
        backDisabled={entry.backDisabled}
        onBack={leavePage}
        rightContent={
          skipVisible ? (
            <button
              type="button"
              className="text-sm text-primary disabled:pointer-events-none disabled:opacity-50"
              disabled={skipDisabled}
              onClick={() => {
                if (
                  left.current ||
                  skippingRef.current ||
                  nearOnboardingSkipDisabled({
                    write: localWrite,
                    skipping: skippingRef.current,
                    pending: busy
                  })
                ) {
                  return
                }
                skippingRef.current = true
                setSkipping(true)
                void (async () => {
                  try {
                    const written = !deferred || localWrite === 'written'
                    if (!written) {
                      const skipped = await persistNearOnboardingSkip({
                        status: 'unwritten',
                        mode: 'create'
                      })
                      if (left.current || !skipped.path) return
                      left.current = true
                      replace(skipped.path)
                      return
                    }
                    const seedLength = useOnboardingStore.getState().seedPhrase.length
                    await persistNearOnboardingSkip({
                      status: 'written',
                      walletId: scope.current?.walletId,
                      accountId: scope.current?.accountId,
                      wordCount: seedLength === 12 || seedLength === 24 ? seedLength : null
                    })
                    if (!scope.current) rememberWalletScope()
                    finish()
                  } catch {
                    skippingRef.current = false
                    if (!left.current) {
                      setSkipping(false)
                      dispatch({ type: 'failure', error: 'unavailable' })
                      setReady(true)
                    }
                  }
                })()
              }}
            >
              {t('onboarding.nearSkip')}
            </button>
          ) : undefined
        }
      />
      {ready && kind === 'named' && (
        <NearNamedAccountForm
          namePrefix={form.namePrefix}
          validation={nearAccountNamePrefixValidation(form.namePrefix)}
          availability={form.availability}
          phase={form.phase}
          error={form.error}
          message={form.message}
          canAbandon={form.canAbandon}
          leading={kindSelector}
          onNamePrefixChange={namePrefix => dispatch({ type: 'prefix', namePrefix })}
          onSuggestName={suggestName}
          onSubmit={submit}
          onRetry={submit}
          onAbandon={useImplicitAccount}
        />
      )}
      {ready && kind === 'implicit' && (
        <>
          <div className="page-content">
            {kindSelector}
            {errorView && (
              <p role="alert" className="text-sm text-danger">
                {nearNamedAccountErrorText(errorView, t)}
              </p>
            )}
          </div>
          <div className="page-footer">
            <Button
              type="button"
              className="h-[45px] w-full"
              disabled={busy}
              isLoading={busy}
              onClick={useImplicitAccount}
            >
              {t('onboarding.continue')}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}

export function NearNamedAccountPage() {
  const { t } = useTranslation()
  const location = useLocation()
  const { goBack } = useNavigate()
  const phraseInMemory = useOnboardingStore(state => state.seedPhrase.length > 0)
  const pendingEntry = nearOpenPageDecision({
    surface: 'new-wallet',
    pending: true,
    phraseInMemory,
    chainCreated: false,
    write: 'idle',
    kind: 'named',
    commitCreated: false
  })
  const choice = useMemo(() => parseNearChoiceQuery(location.search), [location.search])
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const importedSeedPhrase = useOnboardingStore(state => state.importedSeedPhrase)
  const [mode, setMode] = useState<
    'pending' | 'create' | 'import' | 'deferred-import' | 'deferred-create'
  >('pending')
  const modeRef = useRef(mode)
  modeRef.current = mode

  useEffect(() => {
    const activeMode = modeRef.current
    let cancelled = false
    const leaveFinishedImport = () => {
      setMode(activeMode === 'deferred-import' || activeMode === 'import' ? 'pending' : 'create')
    }
    void (async () => {
      const recovery = await readRecoverableNamedAccount()
      if (cancelled) return
      if (recovery) {
        setMode('create')
        return
      }
      const marker = await readNearImportAccountPage()
      if (cancelled) return
      if (marker) {
        setMode('import')
        return
      }
      const onboarding = useOnboardingStore.getState()
      const network = useWalletStore.getState().currentNetwork === 'mainnet' ? 'mainnet' : 'testnet'
      if (
        onboarding.importedSeedPhrase.length > 0 &&
        nearMnemonicImportOpensAccountPage({
          nearSelected: onboarding.selectedNetworkFamilies?.includes('near') ?? false,
          intent: onboarding.nearImportIntent
        })
      ) {
        setMode('deferred-import')
        return
      }
      if (
        onboarding.verificationPassed &&
        onboarding.seedPhrase.length > 0 &&
        nearMnemonicCreateOpensAccountPage({
          network,
          nearSelected: onboarding.selectedNetworkFamilies?.includes('near') ?? false,
          wordCount: onboarding.seedPhrase.length
        })
      ) {
        setMode('deferred-create')
        return
      }
      leaveFinishedImport()
    })().catch(() => {
      if (!cancelled) leaveFinishedImport()
    })
    return () => {
      cancelled = true
    }
  }, [currentWalletId, importedSeedPhrase])

  if (choice.status === 'ready' || choice.status === 'invalid') {
    return <NearImportAccountPage choice={choice.status === 'ready' ? choice.entry : 'invalid'} />
  }
  if (mode === 'import') return <NearImportAccountPage />
  if (mode === 'deferred-import') return <NearImportAccountPage deferred />
  if (mode === 'deferred-create') return <NearWalletCreateAccountPage deferred />
  if (mode === 'create') return <NearWalletCreateAccountPage />
  return (
    <div className="page-container">
      <PageHeader
        title={t('onboarding.nearAccountKindLabel')}
        showBack={pendingEntry.showBack}
        backDisabled={pendingEntry.backDisabled}
        onBack={() => {
          void requestNearChainOpenAbort().finally(() => {
            goBack()
          })
        }}
      />
    </div>
  )
}
