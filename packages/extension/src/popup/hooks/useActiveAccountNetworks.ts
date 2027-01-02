import { useCallback, useEffect, useMemo } from 'react'
import { create } from 'zustand'
import {
  accountNetworksClient,
  projectSelectedAccount,
  resolveEffectiveAccountNetworks,
  type AccountNetworksCatalogView,
  type AccountNetworksView
} from '@/services/account/account-networks-client'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { useSettingsStore } from '@/store/settings-store'
import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import { getAccountDisplayName } from '@/lib/format'
import { waitForDelayOrAbort } from '@/lib/async-utils'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'

interface ActiveCatalog {
  key: string | null
  catalog: AccountNetworksCatalogView | null
  status: 'loading' | 'ready' | 'error'
  pendingChanges: number
  revision: number
}

const useActiveCatalog = create<ActiveCatalog>(() => ({
  key: null,
  catalog: null,
  status: 'loading',
  pendingChanges: 0,
  revision: 0
}))

let pending: { key: string; retry: boolean; promise: Promise<void> } | undefined

async function synchronizeAccountContext(operation: () => Promise<void>) {
  pending = undefined
  useActiveCatalog.setState(state => ({
    key: null,
    catalog: null,
    status: 'loading',
    pendingChanges: state.pendingChanges + 1,
    revision: state.revision + 1
  }))
  try {
    await operation()
  } finally {
    useActiveCatalog.setState(state => ({ pendingChanges: state.pendingChanges - 1 }))
  }
}

let lastChange: { generationId: unknown; hydration: Promise<void>; revision: number } | undefined

export function refreshAccountContext(generationId: unknown) {
  const hydration = synchronizeAccountContext(rehydrateWalletStore)
  lastChange = { generationId, hydration, revision: useActiveCatalog.getState().revision }
  return hydration
}

export async function switchAccountContext(target: { walletId: string; accountId: string }) {
  const previous = useActiveCatalog.getState()
  const wallet = useWalletStore.getState()
  const endpoints = getChainEndpointRuntimeKey(useSettingsStore.getState().chainEndpointSettings)
  await synchronizeAccountContext(async () => {
    const revision = useActiveCatalog.getState().revision
    const selection = await zcashWalletRuntimeClient.switchAccount(
      target.walletId,
      target.accountId
    )
    const change = lastChange
    if (
      !change ||
      change.revision !== revision + 1 ||
      !change.generationId ||
      change.generationId !== selection.generationId ||
      previous.status !== 'ready' ||
      !previous.catalog ||
      previous.key !== catalogKey(walletScope(wallet), endpoints)
    )
      return
    const hydrated = await change.hydration.then(
      () => true,
      () => false
    )
    const current = useWalletStore.getState()
    const native = current.currentWalletId === null && current.currentAccountId === null
    if (
      !hydrated ||
      change.revision !== useActiveCatalog.getState().revision ||
      current.currentNetwork !== wallet.currentNetwork ||
      (!native &&
        (current.currentWalletId !== target.walletId ||
          current.currentAccountId !== target.accountId)) ||
      getChainEndpointRuntimeKey(useSettingsStore.getState().chainEndpointSettings) !== endpoints
    )
      return
    const catalog = projectSelectedAccount(previous.catalog, target, selection)
    if (catalog)
      useActiveCatalog.setState({
        key: catalogKey(walletScope(current), endpoints),
        catalog,
        status: 'ready'
      })
  })
}

function walletScope({
  currentNetwork,
  currentWalletId,
  currentAccountId
}: ReturnType<typeof useWalletStore.getState>) {
  return `${currentNetwork}:${currentWalletId}:${currentAccountId}`
}

function catalogKey(scope: string, endpoints: string) {
  return JSON.stringify([scope, endpoints])
}

function currentCatalogKey(scope = walletScope(useWalletStore.getState())) {
  return catalogKey(
    scope,
    getChainEndpointRuntimeKey(useSettingsStore.getState().chainEndpointSettings)
  )
}

async function refreshCatalog(retry: boolean) {
  if (useActiveCatalog.getState().pendingChanges) return
  const wallet = useWalletStore.getState()
  const scope = walletScope(wallet)
  const key = currentCatalogKey(scope)
  if (pending?.key === key) {
    pending.retry ||= retry
    return pending.promise
  }
  const { currentWalletId, currentAccountId } = wallet
  const matchesScope = (result: AccountNetworksCatalogView | null) => {
    const active = result?.accounts.find(account => account.active)
    return (
      !active ||
      !currentWalletId ||
      !currentAccountId ||
      (active.walletId === currentWalletId && active.accountId === currentAccountId)
    )
  }
  const request = { key, retry, promise: Promise.resolve() }
  const isCurrentRequest = () => pending === request && currentCatalogKey() === key
  pending = request
  const current = useActiveCatalog.getState()
  if (current.key !== key || current.status !== 'ready') {
    useActiveCatalog.setState({
      key,
      catalog: current.key === key ? current.catalog : null,
      status: 'loading'
    })
  }
  request.promise = (async () => {
    try {
      let result = await accountNetworksClient.getCatalog({ scope }).catch(async error => {
        if (!request.retry || !isCurrentRequest()) throw error
        console.error(error)
        await waitForDelayOrAbort(300)
        if (!isCurrentRequest()) throw error
        return accountNetworksClient.getCatalog({ scope })
      })
      if (!isCurrentRequest()) return
      if (!matchesScope(result)) {
        await rehydrateWalletStore()
        if (!isCurrentRequest()) return
        result = await accountNetworksClient.getCatalog({ scope })
        if (!isCurrentRequest()) return
        if (!matchesScope(result))
          throw new Error('Account addresses do not match the active account')
      }
      useActiveCatalog.setState({ catalog: result, status: 'ready' })
    } catch (error) {
      if (!isCurrentRequest()) return
      if (request.retry) console.error(error)
      useActiveCatalog.setState({ status: 'error' })
    } finally {
      if (pending === request) pending = undefined
    }
  })()
  return request.promise
}

export function useActiveAccountNetworks({ retryOnError = false } = {}) {
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const scope = useWalletStore(walletScope)
  const accountDisplayNames = useWalletStore(state => state.accountDisplayNames)
  const endpoints = useSettingsStore(state =>
    getChainEndpointRuntimeKey(state.chainEndpointSettings)
  )
  const key = catalogKey(scope, endpoints)
  const state = useActiveCatalog()
  const catalog = state.key === key ? state.catalog : null
  const refresh = useCallback(() => refreshCatalog(retryOnError), [retryOnError])

  useEffect(() => {
    if (!state.pendingChanges) void refresh()
  }, [key, refresh, state.pendingChanges, state.revision])

  const visibleCatalog = useMemo(() => {
    if (!catalog) return null
    return Object.freeze({
      ...catalog,
      accounts: Object.freeze(
        catalog.accounts.map(account =>
          Object.freeze({
            ...account,
            accountDisplayName: getAccountDisplayName(
              account.walletId,
              account.accountId,
              account.accountDisplayName,
              accountDisplayNames
            )
          })
        )
      )
    })
  }, [accountDisplayNames, catalog])
  const activeAccount: AccountNetworksView | null = visibleCatalog
    ? resolveEffectiveAccountNetworks(visibleCatalog.accounts, currentWalletId, currentAccountId)
    : null

  return Object.freeze({
    catalog: visibleCatalog,
    publicCatalog:
      visibleCatalog || state.pendingChanges
        ? null
        : accountNetworksClient.readCachedPublicCatalog(scope),
    activeAccount,
    loading: state.key !== key || state.status === 'loading',
    error: state.key === key && state.status === 'error',
    refresh,
    contextChanging: state.key !== key || (!catalog && state.status === 'loading')
  })
}
