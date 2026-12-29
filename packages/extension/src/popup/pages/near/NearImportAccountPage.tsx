import { useEffect, useReducer, useRef, useState } from 'react'
import { suggestNearAccountName } from '@/core/chains/near/account-name'
import {
  NEAR_NAMED_ACCOUNT_PATH,
  NEAR_NAME_AVAILABILITY_DEBOUNCE_MS,
  ONBOARDING_CONGRATULATIONS_PATH,
  nearNamedAccountFinishPath,
  nearNamedAvailabilityAccountId,
  stageNearChainOpened
} from '@/core/chains/near/mnemonic-create'
import {
  clearNearAddAccountChoice,
  readNearAddAccountChoice,
  type NearAddAccountEntry,
  type NearEnableEntry
} from '@/core/chains/near/near-choice-entry'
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
  nearImportRequestsImplicitCreation,
  nearNamedAccountErrorText,
  nearNamedAccountErrorView,
  type NearDiscoveryBalanceView,
  type NearImportPageSelection
} from '@/popup/components/near/near-account-ui-model'
import { useTranslation } from '@/i18n'
import { Button } from '@/popup/components/ui/button'
import { Skeleton } from '@/popup/components/ui/skeleton'
import { useNavigate } from '@/popup/provider/Router'
import { zcashWalletRuntimeClient } from '@/popup/services/zcash-wallet-runtime-client'
import {
  accountNetworkFamiliesWithoutSelection,
  type AccountNetworkFamily
} from '@/core/wallet/account-network-selection'
import { useOnboardingStore } from '@/store/onboarding-store'
import { useWalletStore } from '@/store/wallet-store'

import { nearEnableFinishHistorySteps } from './near-enable-return'
import {
  requestNearAccountChoiceCommit,
  requestNearAccountChoiceDiscover,
  requestNearImportAccountCommit,
  requestNearImportAccountDiscover,
  requestNearImportAccountDiscoverPhrase,
  type NearImportAccountPageData,
  type NearImportExistingAccount
} from './near-import-account-client'
import {
  namedAccountCreationView,
  nearNamedAccountCheckMessage,
  nearNamedAccountCreateMessage,
  nearNamedAccountStatusMessage,
  requestNearChainOpenAbort,
  requestNearChainOpenAccount,
  requestNearChainOpenPhrase,
  requestNearNamedAccount,
  requestNearNamedAccountNameAvailable,
  type NearNamedAccountMessageScope
} from './near-named-account-client'
import { nearOpenPageDecision, type NearOpenPageWrite } from './near-open-page-decision'
import {
  nearOnboardingSkipDisabled,
  nearOnboardingSkipVisible,
  type NearOnboardingSkipEntry
} from '@/core/chains/near/near-onboarding-skip'
import { persistNearOnboardingSkip } from './near-onboarding-skip-persist'
import {
  INITIAL_NEAR_NAMED_ACCOUNT_FORM,
  nearNamedAccountCreationFailureSticks,
  reduceNearNamedAccountForm
} from './near-named-account-state'

const STATUS_POLL_MS = 1_000

function randomNearAccountNameBytes(size: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(size))
}

export function NearImportAccountPage({
  deferred = false,
  choice = null
}: {
  readonly deferred?: boolean
  readonly choice?: NearEnableEntry | NearAddAccountEntry | 'invalid' | null
}) {
  const { t } = useTranslation()
  const { replace, goBack, goBackSteps, getPreviousPath } = useNavigate()
  const [form, dispatch] = useReducer(reduceNearNamedAccountForm, INITIAL_NEAR_NAMED_ACCOUNT_FORM)
  const [data, setData] = useState<NearImportAccountPageData | null>(null)
  const [selection, setSelection] = useState<NearImportPageSelection | null>(null)
  const [failed, setFailed] = useState(false)
  const [failedMessage, setFailedMessage] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [skipping, setSkipping] = useState(false)
  const [localWrite, setLocalWrite] = useState<NearOpenPageWrite>('idle')
  const [chainCreated, setChainCreated] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const scope = useRef<NearNamedAccountMessageScope | null>(null)
  const localWriteRef = useRef<NearOpenPageWrite>('idle')
  const phraseInMemory = useOnboardingStore(state => state.importedSeedPhrase.trim().length > 0)
  const onboardingFamilies = useOnboardingStore(state => state.selectedNetworkFamilies)
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const wallets = useWalletStore(state => state.wallets)
  const [addAccountSkipFamilies, setAddAccountSkipFamilies] = useState<
    readonly AccountNetworkFamily[] | null
  >(null)
  const successPath = useRef<string | null>(null)
  const wordCount = useRef<12 | 24 | null>(null)
  const left = useRef(false)
  const skippingRef = useRef(false)
  const seededName = useRef(false)
  const stopped = () => left.current || skippingRef.current

  const markWrite = (write: NearOpenPageWrite) => {
    localWriteRef.current = write
    setLocalWrite(write)
  }

  useEffect(() => {
    if (!choice || choice === 'invalid' || choice.kind !== 'add-account') {
      setAddAccountSkipFamilies(null)
      return
    }
    let cancelled = false
    void readNearAddAccountChoice()
      .then(stored => {
        if (cancelled) return
        if (
          stored &&
          stored.walletId === choice.walletId &&
          stored.derivationIndex === choice.derivationIndex &&
          stored.selectedNetworkFamilies
        ) {
          setAddAccountSkipFamilies(stored.selectedNetworkFamilies)
          return
        }
        setAddAccountSkipFamilies(null)
      })
      .catch(() => {
        if (!cancelled) setAddAccountSkipFamilies(null)
      })
    return () => {
      cancelled = true
    }
  }, [choice])

  const skipEntry: NearOnboardingSkipEntry =
    choice === 'invalid' || choice?.kind === 'enable'
      ? { kind: 'choice' }
      : choice?.kind === 'add-account'
        ? { kind: 'add-account' }
        : deferred
          ? { kind: 'deferred-import' }
          : { kind: 'recovery-import' }
  const recoveryWallet =
    skipEntry.kind === 'recovery-import' && currentWalletId
      ? wallets.find(wallet => wallet.id === currentWalletId)
      : undefined
  const recoveryAccount =
    recoveryWallet?.accounts.find(item => item.derivationIndex === 0) ??
    recoveryWallet?.accounts[0] ??
    null
  const skipSelected: readonly AccountNetworkFamily[] | null =
    skipEntry.kind === 'deferred-import'
      ? onboardingFamilies
      : skipEntry.kind === 'add-account'
        ? addAccountSkipFamilies
        : skipEntry.kind === 'recovery-import'
          ? recoveryAccount
            ? (recoveryAccount.networkSelections?.[currentNetwork] ??
              accountNetworkFamiliesWithoutSelection())
            : null
          : null
  const skipVisible = nearOnboardingSkipVisible({ entry: skipEntry, selected: skipSelected })
  const busy = submitting || skipping || form.phase !== 'idle'
  const skipDisabled = nearOnboardingSkipDisabled({ write: localWrite, skipping, pending: busy })
  const pageSurface =
    choice && choice !== 'invalid' ? 'choice' : deferred ? 'new-wallet' : 'recovery'
  const entry = nearOpenPageDecision({
    surface: pageSurface,
    pending: !ready,
    phraseInMemory,
    chainCreated,
    write: localWrite,
    kind: selection?.type === 'implicit' ? 'implicit' : 'named',
    commitCreated: false
  })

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
      if (cancelled || stopped()) return
      if (deferred) {
        const missingMainnet = discovered.network === 'mainnet' && !discovered.implicitExists
        if (missingMainnet) {
          const opened = await requestNearChainOpenPhrase({
            mnemonic: useOnboardingStore.getState().importedSeedPhrase,
            kind: 'implicit',
            accountId: discovered.implicitAddress
          })
          if (cancelled || stopped()) return
          if (opened.status !== 'created') {
            setData(discovered)
            setFailed(true)
            setFailedMessage(
              opened.status === 'rejected' || opened.status === 'unavailable'
                ? (opened.message ?? null)
                : null
            )
            setReady(true)
            return
          }
          setChainCreated(true)
          await stageNearChainOpened()
        }
        if (cancelled || stopped()) return
        const store = useOnboardingStore.getState()
        store.setNearImportIntent({ type: 'implicit', mlDsaFullAccess })
        markWrite('writing')
        const path =
          store.flowMode === 'addWallet'
            ? await store.addImportedWallet()
            : await store.importWallet()
        if (cancelled || stopped()) return
        if (!path) {
          markWrite('idle')
          setData(discovered)
          setFailed(true)
          setReady(true)
          return
        }
        markWrite('written')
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
      if (discovered.network === 'mainnet' && !discovered.implicitExists) {
        const record = useWalletStore.getState().getWallet(current.walletId)
        const account = record?.accounts.find(item => item.id === current.accountId)
        const index = account?.derivationIndex
        if (typeof index !== 'number') {
          setData(discovered)
          setFailed(true)
          setReady(true)
          return
        }
        const opened = await requestNearChainOpenAccount({
          walletId: current.walletId,
          derivationIndex: index,
          kind: 'implicit',
          nearAccountId: discovered.implicitAddress,
          wordCount: count
        })
        if (cancelled || stopped()) return
        if (opened.status !== 'created') {
          setData(discovered)
          setFailed(true)
          setFailedMessage(
            opened.status === 'rejected' || opened.status === 'unavailable'
              ? (opened.message ?? null)
              : null
          )
          setReady(true)
          return
        }
      }
      if (cancelled || stopped()) return
      const result = await requestNearImportAccountCommit({
        walletId: current.walletId,
        accountId: current.accountId,
        wordCount: count,
        selection: 'implicit',
        nearAccountId: discovered.implicitAddress,
        mlDsaFullAccess
      })
      if (cancelled || stopped()) return
      if (result === 'committed') {
        await finish()
        return
      }
      setData(discovered)
      setFailed(true)
      setReady(true)
    }
    const applyDiscovery = async (discovered: NearImportAccountPageData, showChooser = false) => {
      if (cancelled || stopped()) return
      const view = pageView(discovered, choice)
      if (discovered.matchingWallet) {
        setData(discovered)
        setFailed(false)
        setFailedMessage(null)
        setSelection(view.defaultSelection)
        setReady(true)
        return
      }
      if (!showChooser) {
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
      if (choice === 'invalid') {
        if (!cancelled) {
          setData(null)
          setFailed(true)
          setReady(true)
        }
        return
      }
      if (choice) {
        if (choice.kind === 'enable') {
          scope.current = { walletId: choice.walletId, accountId: choice.accountId }
        }
        const discovered = await requestNearAccountChoiceDiscover({
          kind: choice.kind,
          walletId: choice.walletId,
          ...(choice.kind === 'enable'
            ? { accountId: choice.accountId }
            : { derivationIndex: choice.derivationIndex })
        })
        if (cancelled || stopped()) return
        if (!discovered) {
          setData(null)
          setFailed(true)
          setReady(true)
          return
        }
        if (discovered.wordCount === 12 || discovered.wordCount === 24) {
          wordCount.current = discovered.wordCount
        }
        await applyDiscovery(discovered, true)
        return
      }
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
        if (cancelled || stopped()) return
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
      if (cancelled || stopped()) return
      if (!discovered) {
        setData(null)
        setFailed(true)
        setReady(true)
        return
      }
      await applyDiscovery(discovered)
    })().catch(() => {
      if (!cancelled && !stopped()) {
        if (localWriteRef.current === 'writing') markWrite('idle')
        setData(null)
        setFailed(true)
        setReady(true)
      }
    })
    return () => {
      cancelled = true
    }
  }, [attempt, choice, deferred, replace])

  useEffect(() => {
    if (choice) return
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
  }, [choice, form.phase, ready, replace])

  useEffect(() => {
    if (!ready || !data || seededName.current || form.phase !== 'idle') return
    if (!pageView(data, choice).showCreateNamed) return
    seededName.current = true
    if (form.namePrefix.length === 0) {
      dispatch({ type: 'prefix', namePrefix: suggestNearAccountName(randomNearAccountNameBytes) })
    }
  }, [ready, data, form.phase, form.namePrefix])

  useEffect(() => {
    if (!ready || form.phase !== 'idle' || selection?.type !== 'create-named') return
    if (nearNamedAccountCreationFailureSticks(form.error)) return
    const accountId = nearNamedAvailabilityAccountId(form.namePrefix)
    const current = scope.current
    if (!accountId || (!current && !deferred && !choice)) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      dispatch({ type: 'checking' })
      const request =
        current && !choice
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
  }, [choice, deferred, form.error, form.namePrefix, form.phase, ready, selection])

  const view = data ? pageView(data, choice) : null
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
            data.implicitBalanceYocto !== null && data.implicitMlDsaFullAccess !== null,
          ...(choice ? { allowImplicitCreate: data.network === 'mainnet' } : {})
        })
      : null
  const errorView = nearNamedAccountErrorView(form.error, form.availability, form.message)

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
    else if (creation.type === 'failure')
      dispatch({ type: 'failure', error: creation.error, message: creation.message })
    else dispatch({ type: 'ended' })
  }

  const sendNamedImportCreate = (current: NearNamedAccountMessageScope, nearAccountId: string) => {
    void requestNearNamedAccount(nearNamedAccountCreateMessage({ ...current, nearAccountId }))
      .then(result => settleNamedImport(result))
      .catch(() => {
        if (!left.current) dispatch({ type: 'failure', error: 'unavailable' })
      })
  }

  const rememberImportedScope = (): NearNamedAccountMessageScope | null => {
    const wallet = useWalletStore.getState()
    const walletId = wallet.currentWalletId
    const record = walletId ? wallet.getWallet(walletId) : undefined
    const account = record?.accounts.find(item => item.derivationIndex === 0) ?? record?.accounts[0]
    if (!walletId || !account) return null
    const current = { walletId, accountId: account.id }
    scope.current = current
    return current
  }

  const writeImportedWallet = async (
    stageChain: boolean
  ): Promise<{ readonly path: string | null; readonly written: boolean }> => {
    const before = useWalletStore.getState().currentWalletId
    let persisted = false
    if (stopped()) return { path: null, written: false }
    markWrite('writing')
    try {
      const store = useOnboardingStore.getState()
      if (stageChain) await stageNearChainOpened()
      let path =
        store.flowMode === 'addWallet'
          ? await store.addImportedWallet()
          : await store.importWallet()
      if (stopped()) return { path: null, written: persisted }
      const after = useWalletStore.getState().currentWalletId
      const wrote = path !== null || (after !== null && after !== before)
      if (!wrote) {
        markWrite('idle')
        dispatch({ type: 'failure', error: 'unavailable' })
        return { path: null, written: false }
      }
      persisted = true
      if (path === null) {
        if ((await readNearImportAccountPage()) !== null) {
          path = NEAR_NAMED_ACCOUNT_PATH
        }
      }
      if (stopped()) return { path: null, written: true }
      markWrite('written')
      return { path, written: true }
    } catch (error) {
      markWrite(persisted ? 'written' : 'idle')
      throw error
    }
  }

  const provisionDeferredNamedImport = async (nearAccountId: string) => {
    try {
      const store = useOnboardingStore.getState()
      const opened = await requestNearChainOpenPhrase({
        mnemonic: store.importedSeedPhrase,
        kind: 'named',
        accountId: nearAccountId
      })
      if (stopped()) return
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
      store.setNearImportIntent({ type: 'create-named' })
      const saved = await writeImportedWallet(true)
      if (!saved.written) return
      if (stopped()) return
      const current = rememberImportedScope()
      if (!current) {
        dispatch({ type: 'failure', error: 'unavailable' })
        return
      }
      sendNamedImportCreate(current, nearAccountId)
    } catch {
      if (!left.current) dispatch({ type: 'failure', error: 'unavailable' })
    }
  }

  const finishChoice = async (accountId: string) => {
    if (!choice || choice === 'invalid' || left.current) return
    if (choice.kind === 'add-account') {
      await zcashWalletRuntimeClient.switchAccount(choice.walletId, accountId)
    }
    if (left.current) return
    left.current = true
    if (choice.kind === 'add-account') replace('/')
    else if (
      nearEnableFinishHistorySteps({
        previousPath: getPreviousPath(),
        earlierPath: getPreviousPath(2)
      }) === 2
    ) {
      goBackSteps(2)
    } else goBack()
  }

  const choiceCommit = (chosen: NearImportPageSelection, page: NearImportAccountPageData) => {
    if (!choice || choice === 'invalid') return null
    const nearAccountId =
      chosen.type === 'implicit'
        ? page.implicitAddress
        : chosen.type === 'create-named'
          ? nearNamedAvailabilityAccountId(form.namePrefix)
          : chosen.accountId
    if (!nearAccountId) return null
    const mlDsaFullAccess =
      chosen.type === 'named'
        ? page.namedAccounts.find(account => account.accountId === chosen.accountId)
            ?.mlDsaFullAccess === true
        : chosen.type === 'bound-implicit'
          ? page.boundImplicitAccounts.find(account => account.accountId === chosen.accountId)
              ?.mlDsaFullAccess === true
          : chosen.type === 'implicit'
            ? page.implicitMlDsaFullAccess === true
            : false
    return {
      kind: choice.kind,
      walletId: choice.walletId,
      ...(choice.kind === 'enable'
        ? {
            accountId: choice.accountId,
            ...(choice.nearOnly ? { nearOnly: true as const } : {})
          }
        : { derivationIndex: choice.derivationIndex }),
      selection: chosen.type,
      nearAccountId,
      mlDsaFullAccess
    }
  }

  const runChoiceCommit = async (
    message: NonNullable<ReturnType<typeof choiceCommit>>,
    page: NearImportAccountPageData,
    chosen: NearImportPageSelection
  ) => {
    if (!choice || choice === 'invalid') return
    setSubmitting(true)
    dispatch(chosen.type === 'create-named' ? { type: 'creating' } : { type: 'idle' })
    try {
      const opensOnChain =
        page.network === 'mainnet' &&
        (chosen.type === 'create-named' || (chosen.type === 'implicit' && !page.implicitExists))
      if (opensOnChain) {
        const index =
          choice.kind === 'add-account'
            ? choice.derivationIndex
            : useWalletStore
                .getState()
                .getWallet(choice.walletId)
                ?.accounts.find(account => account.id === choice.accountId)?.derivationIndex
        if (typeof index !== 'number' || wordCount.current === null) {
          dispatch({ type: 'failure', error: 'unavailable' })
          return
        }
        const opened = await requestNearChainOpenAccount({
          walletId: choice.walletId,
          derivationIndex: index,
          kind: chosen.type === 'implicit' ? 'implicit' : 'named',
          nearAccountId: message.nearAccountId,
          wordCount: wordCount.current
        })
        if (left.current) return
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
      } else {
        setChainCreated(true)
      }
      markWrite('writing')
      const result = await requestNearAccountChoiceCommit(message)
      if (left.current) return
      if (result.status === 'committed') {
        markWrite('written')
        await finishChoice(result.accountId)
        return
      }
      markWrite('idle')
      dispatch({ type: 'failure', error: 'unavailable' })
    } catch {
      markWrite(localWriteRef.current === 'written' ? 'written' : 'idle')
      if (!left.current) dispatch({ type: 'failure', error: 'unavailable' })
    } finally {
      if (!left.current) setSubmitting(false)
    }
  }

  const confirmChoice = () => {
    const page = data
    const chosen = selection
    if (
      !page ||
      !chosen ||
      !action ||
      action === 'create-named' ||
      chosen.type === 'create-named' ||
      busy
    ) {
      return
    }
    if (chosen.type === 'implicit' && page.implicitMlDsaFullAccess === null) return
    const message = choiceCommit(chosen, page)
    if (!message) return
    void runChoiceCommit(message, page, chosen)
  }

  const leaveChoice = () => {
    if (left.current || entry.backDisabled) return
    left.current = true
    void (async () => {
      await requestNearChainOpenAbort().catch(() => undefined)
      if (choice && choice !== 'invalid' && choice.kind === 'add-account') {
        const stored = await readNearAddAccountChoice()
        if (!stored?.createdAccountId) await clearNearAddAccountChoice()
      }
      goBack()
    })()
  }

  const createNamed = () => {
    const nearAccountId = nearNamedAvailabilityAccountId(form.namePrefix)
    if (!nearAccountId || form.phase !== 'idle' || busy) return
    if (choice && choice !== 'invalid') {
      const page = data
      if (!page) return
      const message = choiceCommit({ type: 'create-named' }, page)
      if (!message) return
      dispatch({ type: 'creating' })
      void runChoiceCommit(message, page, { type: 'create-named' })
      return
    }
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
    if (busy) return
    if (localWriteRef.current === 'written') {
      const path = successPath.current
      if (path) replace(path)
      else await finish()
      return
    }
    const page = data
    const chosen = selection
    const count = wordCount.current
    if (!page || !chosen || !count || !action || action === 'create-named') return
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
      if (stopped()) return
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
        const next = pageView(fresh, choice)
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
      const requestsCreation =
        chosen.type === 'implicit' &&
        !fresh.implicitExists &&
        nearImportRequestsImplicitCreation({
          action,
          network: fresh.network
        })
      if (requestsCreation) {
        const opened = await requestNearChainOpenPhrase({
          mnemonic: phrase,
          kind: 'implicit',
          accountId: fresh.implicitAddress
        })
        if (stopped()) return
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
      } else {
        setChainCreated(true)
      }
      const saved = await writeImportedWallet(requestsCreation)
      if (stopped() || !saved.written) return
      if (saved.path) successPath.current = saved.path
      if (saved.path) replace(saved.path)
      else await finish()
    } catch {
      if (!left.current) dispatch({ type: 'failure', error: 'unavailable' })
    } finally {
      if (!left.current) setSubmitting(false)
    }
  }

  const continueSelection = () => {
    if (data?.matchingWallet) return
    if (choice && choice !== 'invalid') {
      void confirmChoice()
      return
    }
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
    const task = (async (): Promise<'committed' | 'unavailable' | 'failed'> => {
      const requestsCreation =
        chosen.type === 'implicit' &&
        nearImportRequestsImplicitCreation({ action, network: page.network })
      if (requestsCreation) {
        const index = useWalletStore
          .getState()
          .getWallet(current.walletId)
          ?.accounts.find(account => account.id === current.accountId)?.derivationIndex
        if (typeof index !== 'number') return 'unavailable'
        const opened = await requestNearChainOpenAccount({
          walletId: current.walletId,
          derivationIndex: index,
          kind: 'implicit',
          nearAccountId: page.implicitAddress,
          wordCount: count
        })
        if (left.current) return 'failed'
        if (opened.status !== 'created') {
          const view = namedAccountCreationView(opened)
          dispatch({
            type: 'failure',
            error: view.type === 'failure' ? view.error : 'unavailable',
            message: view.type === 'failure' ? view.message : undefined
          })
          return 'failed'
        }
        setChainCreated(true)
      }
      markWrite('writing')
      const committed = await requestNearImportAccountCommit({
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
              : page.boundImplicitAccounts.find(account => account.accountId === chosen.accountId)
                  ?.mlDsaFullAccess === true
      })
      if (committed !== 'committed') {
        markWrite('idle')
        return 'unavailable'
      }
      markWrite('written')
      return 'committed'
    })()
    void task
      .then(async result => {
        if (left.current) return
        if (result === 'committed') {
          await finish()
          return
        }
        if (result === 'failed') return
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
      {data?.namedLookup === 'unavailable' && !failed && (
        <InlineError
          className="mb-3"
          message={t('onboarding.nearNamedAccountsUnavailable')}
          retryLabel={t('common.retry')}
          onRetry={() => {
            setReady(false)
            setAttempt(value => value + 1)
          }}
        />
      )}
      <div
        role="radiogroup"
        aria-label={t('onboarding.nearAccountKindLabel')}
        className="grid gap-3"
      >
        {view.rows.map(row => {
          const selected = selection !== null && sameSelection(row.selection, selection)
          const title =
            row.labelKey !== null ? t(`onboarding.${row.labelKey}`) : (row.accountId ?? '')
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
              {row.hintKey && (
                <p className="mt-2 text-xs text-danger">{t(`onboarding.${row.hintKey}`)}</p>
              )}
              {row.balance?.status === 'error' && (
                <InlineError
                  className="mt-1"
                  message={t('onboarding.nearBalanceUnavailable')}
                  retryLabel={t('common.retry')}
                  onRetry={() => setAttempt(value => value + 1)}
                />
              )}
            </div>
          )
        })}
      </div>
      {view.truncated && (
        <p className="mt-3 text-xs text-muted">{t('onboarding.nearDiscoveryTruncated')}</p>
      )}
      {view.blockedWalletName && (
        <p className="mt-3 break-all rounded-lg border border-warning/25 bg-warning-surface px-3 py-2 text-xs leading-4 text-warning">
          {t('onboarding.nearMnemonicAlreadyUsed', { wallet: view.blockedWalletName })}
        </p>
      )}
      {view.showPrivateKeyImportWarning && (
        <p className="mt-3 rounded-lg border border-warning/25 bg-warning-surface px-3 py-2 text-xs leading-4 text-warning">
          {t('onboarding.nearMnemonicPrivateKeyImportWarning')}
        </p>
      )}
    </div>
  ) : null

  return (
    <div className="page-container">
      <PageHeader
        title={t('onboarding.nearAccountKindLabel')}
        showBack={entry.showBack}
        onBack={() => {
          if (choice && choice !== 'invalid') leaveChoice()
          else if (!entry.backDisabled && !left.current) {
            left.current = true
            void requestNearChainOpenAbort().finally(() => {
              goBack()
            })
          }
        }}
        backDisabled={entry.backDisabled}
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
                    write: localWriteRef.current,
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
                    if (choice && choice !== 'invalid' && choice.kind === 'add-account') {
                      await persistNearOnboardingSkip({
                        status: 'add-account',
                        walletId: choice.walletId,
                        derivationIndex: choice.derivationIndex
                      })
                      if (left.current) return
                      left.current = true
                      replace('/')
                      return
                    }
                    const written = !deferred || localWriteRef.current === 'written'
                    if (!written) {
                      const skipped = await persistNearOnboardingSkip({
                        status: 'unwritten',
                        mode: 'import'
                      })
                      if (left.current || !skipped.path) return
                      left.current = true
                      replace(skipped.path)
                      return
                    }
                    await persistNearOnboardingSkip({
                      status: 'written',
                      walletId: scope.current?.walletId,
                      accountId: scope.current?.accountId,
                      wordCount: wordCount.current
                    })
                    await finish()
                  } catch {
                    skippingRef.current = false
                    if (!left.current) {
                      setSkipping(false)
                      setReady(true)
                      if (data) dispatch({ type: 'failure', error: 'unavailable' })
                      else setFailed(true)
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
      {!ready && <NearImportAccountSkeleton />}
      {ready && failed && (
        <div className="page-content">
          <InlineError
            message={failedMessage ?? t('onboarding.addressesFailed')}
            retryLabel={t('common.retry')}
            onRetry={() => {
              setFailed(false)
              setFailedMessage(null)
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
          message={form.message}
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
                message={nearNamedAccountErrorText(errorView, t)}
                retryLabel={t('common.retry')}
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
              {t(`onboarding.${action ? nearImportPageButtonKey(action) : 'continue'}`)}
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

function pageView(
  data: NearImportAccountPageData,
  choice: NearEnableEntry | NearAddAccountEntry | 'invalid' | null | undefined
) {
  return nearImportPageView({
    network: data.network,
    implicitAddress: data.implicitAddress,
    implicitExists: data.implicitExists,
    implicitBalanceYocto: data.implicitBalanceYocto,
    implicitBalanceState: data.implicitBalanceYocto === null ? 'error' : 'ready',
    implicitAlreadyImported: data.implicitAlreadyImported,
    implicitEd25519FullAccess: data.implicitEd25519FullAccess,
    truncated: data.truncated,
    namedLookup: data.namedLookup,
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
    })),
    matchingWalletName: data.matchingWallet?.walletName ?? null,
    matchingNearAccountId: data.matchingNearAccountId,
    ...(!choice ? { indexZeroKeyHeldByPrivateKey: data.indexZeroKeyHeldByPrivateKey } : {})
  })
}

function RowBalance({ balance }: { readonly balance: NearDiscoveryBalanceView }) {
  const { t } = useTranslation()
  if (balance.status === 'added') {
    return <span className="shrink-0 text-xs text-muted">{t('onboarding.nearAdded')}</span>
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
