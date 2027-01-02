import type { DAppExecutionModeScope } from '@/core/dapp/dapp-execution-mode'
import { accountNetworksClient } from '@/services/account/account-networks-client'
import { dappExecutionModeClient } from '@/services/dapp/dapp-execution-mode-client'
import { runWalletConfirm, usesWalletSigning } from '@/services/hardware/wallet-signing'
import { subscribePortfolioUpdates } from '@/services/balance'
import {
  incognitoSetupScopeKey,
  useIncognitoSetupStore,
  type SetupStatus
} from '@/store/incognito-setup-store'

interface SetupWatch {
  readonly scope: DAppExecutionModeScope
  readonly unsubscribe: () => void
  consumers: number
}

const watches = new Map<string, SetupWatch>()
const reads = new Map<string, { refreshPending: boolean }>()
let sessionRevision = 0

function readSetup(scope: DAppExecutionModeScope): void {
  const key = incognitoSetupScopeKey(scope)
  const pending = reads.get(key)
  if (pending) {
    pending.refreshPending = true
    return
  }

  const request = { refreshPending: false }
  reads.set(key, request)
  const { entries, update } = useIncognitoSetupStore.getState()
  if (!entries.has(key)) update(key, 'loading')

  function finish(status: SetupStatus): void {
    if (reads.get(key) !== request) return
    reads.delete(key)
    update(key, status)
    if (request.refreshPending && watches.has(key)) readSetup(scope)
  }

  void dappExecutionModeClient.readPrivateSetup(scope).then(
    completed => finish(completed ? 'complete' : 'available'),
    () => finish('error')
  )
}

export function watchIncognitoSetup(scope: DAppExecutionModeScope): () => void {
  const key = incognitoSetupScopeKey(scope)
  const existing = watches.get(key)
  const watch = existing ?? {
    scope,
    consumers: 0,
    unsubscribe: subscribePortfolioUpdates(
      { network: scope.network, walletId: scope.keyDomainId, accountId: scope.accountId },
      channel => {
        if (channel === 'portfolio') readSetup(scope)
      }
    )
  }
  watch.consumers += 1
  if (!existing) {
    watches.set(key, watch)
    readSetup(scope)
  }
  return () => {
    watch.consumers -= 1
    if (watch.consumers !== 0) return
    watch.unsubscribe()
    watches.delete(key)
  }
}

export function retryIncognitoSetup(scope: DAppExecutionModeScope): void {
  useIncognitoSetupStore.getState().update(incognitoSetupScopeKey(scope), 'loading')
  readSetup(scope)
}

export function refreshIncognitoSetup(): void {
  for (const { scope } of watches.values()) readSetup(scope)
}

export function clearIncognitoSetup(): void {
  sessionRevision += 1
  reads.clear()
  useIncognitoSetupStore.getState().clear()
}

async function scopedAccountUsesWalletSigning(scope: DAppExecutionModeScope): Promise<boolean> {
  const catalog = await accountNetworksClient.getCatalog({ deriveMissingAddresses: false })
  const account = catalog?.accounts.find(
    candidate => candidate.walletId === scope.keyDomainId && candidate.accountId === scope.accountId
  )
  return usesWalletSigning(account?.walletSource)
}

export async function completeIncognitoSetup(
  scope: DAppExecutionModeScope,
  beforeConfirm: (hostedSigning: boolean) => Promise<void>
): Promise<boolean> {
  const hostedSigning = await scopedAccountUsesWalletSigning(scope)
  await beforeConfirm(hostedSigning)
  return runWalletConfirm(hostedSigning, async () => {
    const revision = sessionRevision
    await dappExecutionModeClient.completePrivateSetup(scope)
    if (sessionRevision !== revision) return false
    const key = incognitoSetupScopeKey(scope)
    reads.delete(key)
    useIncognitoSetupStore.getState().update(key, 'complete')
    return true
  })
}
