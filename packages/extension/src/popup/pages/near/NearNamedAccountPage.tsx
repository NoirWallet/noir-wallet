import { useEffect, useReducer, useRef, useState } from 'react'
import { suggestNearAccountName } from '@/core/chains/near/account-name'
import {
  clearNearImportAccountPage,
  readNearImportAccountPage
} from '@/core/chains/near/mnemonic-import'
import {
  NEAR_NAME_AVAILABILITY_DEBOUNCE_MS,
  nearNamedAccountFinishPath,
  nearNamedAvailabilityAccountId,
  readNearNamedAccountScope
} from '@/core/chains/near/mnemonic-create'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { NearAccountKindSelector } from '@/popup/components/near/NearAccountKindSelector'
import { NearNamedAccountForm } from '@/popup/components/near/NearNamedAccountForm'
import {
  nearAccountNamePrefixValidation,
  nearNamedAccountErrorView,
  type NearAccountKind
} from '@/popup/components/near/near-account-ui-model'
import { Button } from '@/popup/components/ui/button'
import { useOnboardingTranslation } from '@/popup/components/onboarding/useOnboardingTranslation'
import { useLocation, useNavigate } from '@/popup/provider/Router'
import { useWalletStore } from '@/store/wallet-store'
import { NearImportAccountPage } from './NearImportAccountPage'
import {
  namedAccountCreationView,
  nearAccountNamePrefix,
  nearNamedAccountAbandonMessage,
  nearNamedAccountCheckMessage,
  nearNamedAccountCreateMessage,
  nearNamedAccountStatusMessage,
  readRecoverableNamedAccount,
  requestNearNamedAccount,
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

function NearWalletCreateAccountPage() {
  const { t } = useOnboardingTranslation()
  const { replace } = useNavigate()
  const location = useLocation()
  const [form, dispatch] = useReducer(reduceNearNamedAccountForm, INITIAL_NEAR_NAMED_ACCOUNT_FORM)
  const [kind, setKind] = useState<NearAccountKind>('named')
  const scope = useRef<NearNamedAccountMessageScope | null>(null)
  const left = useRef(false)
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
      } else if (view.type === 'failure') dispatch({ type: 'failure', error: view.error })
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
  }, [location.search, replace])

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
    if (!ready || seededName.current || form.phase !== 'idle') return
    seededName.current = true
    if (form.namePrefix.length === 0) {
      dispatch({ type: 'prefix', namePrefix: suggestNearAccountName(randomNearAccountNameBytes) })
    }
  }, [ready, form.phase, form.namePrefix])

  useEffect(() => {
    if (!ready || form.phase !== 'idle' || kind !== 'named') return
    const accountId = nearNamedAvailabilityAccountId(form.namePrefix)
    const current = scope.current
    if (!accountId || !current) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      dispatch({ type: 'checking' })
      void requestNearNamedAccount(
        nearNamedAccountCheckMessage({ ...current, nearAccountId: accountId })
      )
        .then(result => {
          if (controller.signal.aborted || left.current) return
          if (result.status === 'created') {
            finish()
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
  }, [form.namePrefix, form.phase, kind, ready])

  const suggestName = () => {
    if (form.phase !== 'idle') return
    dispatch({ type: 'prefix', namePrefix: suggestNearAccountName(randomNearAccountNameBytes) })
  }

  const submit = () => {
    const current = scope.current
    const nearAccountId = nearNamedAvailabilityAccountId(form.namePrefix)
    if (!current || !nearAccountId || form.phase !== 'idle') return
    dispatch({ type: 'creating' })
    void requestNearNamedAccount(nearNamedAccountCreateMessage({ ...current, nearAccountId }))
      .then(async result => {
        if (left.current) return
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
            dispatch({ type: 'failure', error: view.error })
            return
          }
          dispatch({ type: 'idle' })
          return
        }
        const view = namedAccountCreationView(result)
        if (view.type === 'success') finish()
        else if (view.type === 'confirming') dispatch({ type: 'confirming' })
        else if (view.type === 'failure') dispatch({ type: 'failure', error: view.error })
      })
      .catch(() => {
        if (!left.current) dispatch({ type: 'failure', error: 'unavailable' })
      })
  }

  const abandon = () => {
    const current = scope.current
    if (!current || left.current) return
    dispatch({ type: 'creating' })
    void requestNearNamedAccount(nearNamedAccountAbandonMessage(current))
      .then(result => {
        if (left.current) return
        if (result.status === 'abandoned' || result.status === 'unsupported') {
          finish()
          return
        }
        dispatch({ type: 'failure', error: 'unavailable' })
      })
      .catch(() => {
        if (!left.current) dispatch({ type: 'failure', error: 'unavailable' })
      })
  }

  const busy = form.phase !== 'idle'
  const errorView = nearNamedAccountErrorView(form.error, form.availability)
  const kindSelector = (
    <div className="mb-5">
      <NearAccountKindSelector value={kind} onChange={setKind} disabled={busy} />
    </div>
  )

  return (
    <div className="page-container">
      <PageHeader title={t('nearAccountKindLabel')} />
      {ready && kind === 'named' && (
        <NearNamedAccountForm
          namePrefix={form.namePrefix}
          validation={nearAccountNamePrefixValidation(form.namePrefix)}
          availability={form.availability}
          phase={form.phase}
          error={form.error}
          canAbandon={form.canAbandon}
          leading={kindSelector}
          onNamePrefixChange={namePrefix => dispatch({ type: 'prefix', namePrefix })}
          onSuggestName={suggestName}
          onSubmit={submit}
          onRetry={submit}
          onAbandon={abandon}
        />
      )}
      {ready && kind === 'implicit' && (
        <>
          <div className="page-content">
            {kindSelector}
            {errorView && (
              <p role="alert" className="text-sm text-danger">
                {t(errorView.messageKey)}
              </p>
            )}
          </div>
          <div className="page-footer">
            <Button
              type="button"
              className="h-[45px] w-full"
              disabled={busy}
              isLoading={busy}
              onClick={abandon}
            >
              {t('continue')}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}

export function NearNamedAccountPage() {
  const { t } = useOnboardingTranslation()
  const [mode, setMode] = useState<'pending' | 'create' | 'import'>('pending')

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const recovery = await readRecoverableNamedAccount()
      if (cancelled) return
      if (recovery) {
        setMode('create')
        return
      }
      const marker = await readNearImportAccountPage()
      if (!cancelled) setMode(marker ? 'import' : 'create')
    })().catch(() => {
      if (!cancelled) setMode('create')
    })
    return () => {
      cancelled = true
    }
  }, [])

  if (mode === 'import') return <NearImportAccountPage />
  if (mode === 'create') return <NearWalletCreateAccountPage />
  return (
    <div className="page-container">
      <PageHeader title={t('nearAccountKindLabel')} />
    </div>
  )
}
