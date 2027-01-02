import {
  resolveEffectiveActiveAccountIdentity,
  type ActiveAccountIdentity
} from '@/core/accounts/active-account-identity'
import { accountNetworksClient } from '@/services/account/account-networks-client'
import { getOwnExtensionSenderContext } from '@/lib/runtime-sender'
import { useWalletStore } from '@/store/wallet-store'

let lastNativeAccount: ActiveAccountIdentity | null = null
let nativeAccountListenerInstalled = false

function observeNativeAccountInvalidation() {
  if (nativeAccountListenerInstalled) return
  nativeAccountListenerInstalled = true
  chrome.runtime.onMessage.addListener((message: unknown, sender: chrome.runtime.MessageSender) => {
    if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'service-worker') return
    if (
      typeof message !== 'object' ||
      message === null ||
      (message as { type?: unknown }).type !== 'ACCOUNT_CONTEXT_CHANGED'
    ) {
      return
    }
    lastNativeAccount = null
  })
}

export function rememberGasStationNativeAccount(account: ActiveAccountIdentity | null): void {
  observeNativeAccountInvalidation()
  lastNativeAccount = account
    ? Object.freeze({ walletId: account.walletId, accountId: account.accountId })
    : null
}

function nativeAccountFromCatalog(
  catalog: { accounts: readonly { walletId: string; accountId: string; active: boolean }[] } | null
): ActiveAccountIdentity | null {
  const active = catalog?.accounts.find(account => account.active)
  return active ? { walletId: active.walletId, accountId: active.accountId } : null
}

/** Storage V2-only wallets leave the persisted pointer empty; fall back to the catalog account. */
export function resolveGasStationAccountIdentity(input: {
  readonly currentWalletId: string | null
  readonly currentAccountId: string | null
  readonly nativeAccount: ActiveAccountIdentity | null
}): ActiveAccountIdentity | null {
  return resolveEffectiveActiveAccountIdentity(input)
}

export function readGasStationAccountIdentitySync(): ActiveAccountIdentity | null {
  observeNativeAccountInvalidation()
  const state = useWalletStore.getState()
  return resolveGasStationAccountIdentity({
    currentWalletId: state.currentWalletId,
    currentAccountId: state.currentAccountId,
    nativeAccount: lastNativeAccount
  })
}

export function readGasStationAccountContext() {
  const { currentNetwork: network } = useWalletStore.getState()
  const identity = readGasStationAccountIdentitySync()
  return {
    network,
    walletId: identity?.walletId ?? null,
    accountId: identity?.accountId ?? null
  }
}

export async function resolvePopupGasStationAccountIdentity(): Promise<ActiveAccountIdentity | null> {
  const remembered = readGasStationAccountIdentitySync()
  if (remembered) return remembered

  const state = useWalletStore.getState()
  const scope = `${state.currentNetwork}:${state.currentWalletId}:${state.currentAccountId}`
  const catalog =
    accountNetworksClient.readCachedCatalog(scope) ??
    (await accountNetworksClient.getCatalog({ scope }))
  const nativeAccount = nativeAccountFromCatalog(catalog)
  rememberGasStationNativeAccount(nativeAccount)
  const latest = useWalletStore.getState()
  return resolveGasStationAccountIdentity({
    currentWalletId: latest.currentWalletId,
    currentAccountId: latest.currentAccountId,
    nativeAccount
  })
}
