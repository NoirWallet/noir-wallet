import { connectionAuthorizesAccountForWalletStatus, dappManager } from '@/core/dapp/dapp-manager'
import { isShieldUnlockRetryError } from '@/core/dapp/shield-provider'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { credentialSession } from '@/background/credential-session'
import type { ConfidentialFundingCoordinator } from '../providers/near-confidential/background/coordinator'
import type { ShieldService } from '../service'
import { handleShieldDAppRequest, resolveShieldDappScope } from './dapp-handler'

export async function handleShieldDappChainRequest(input: {
  readonly method: string
  readonly params: unknown
  readonly origin: string
  readonly getCoordinator: () => ConfidentialFundingCoordinator | null
  readonly getService?: () => ShieldService | null
  readonly promptUnlock: () => Promise<void>
  readonly readActiveAccount: () => Promise<Readonly<{
    reference: Readonly<{ walletId: string; accountId: string }>
  }> | null>
  readonly requestExternalApproval: (
    origin: string,
    action: string,
    summary: Readonly<Record<string, string>>
  ) => Promise<Readonly<{ approved: boolean }>>
}): Promise<unknown> {
  if (!(await credentialSession.hasUnlockSession())) await input.promptUnlock()
  await rehydrateWalletStore()
  const readShieldScope = async () => {
    const wallet = useWalletStore.getState()
    if (wallet.currentNetwork !== DEFAULT_NETWORK) return null
    const active = await input.readActiveAccount()
    return resolveShieldDappScope({
      network: wallet.currentNetwork,
      activeAccount: active
        ? {
            walletId: active.reference.walletId,
            accountId: active.reference.accountId
          }
        : null,
      retainedWalletId: wallet.currentWalletId,
      retainedAccountId: wallet.currentAccountId
    })
  }
  // Signing acquires this same account-context lock. Holding it around
  // the handler deadlocks the first Shield session and drops the dApp response.
  const requestShield = async () =>
    handleShieldDAppRequest({
      method: input.method,
      params: input.params,
      coordinator: input.getCoordinator(),
      service: input.getService?.() ?? null,
      origin: input.origin,
      scope: await readShieldScope(),
      readScope: readShieldScope,
      walletConnected: async (origin, scope) => {
        const connection = await dappManager.getConnection(origin)
        if (!connection) return false
        return connectionAuthorizesAccountForWalletStatus(connection, {
          walletId: scope.keyDomainId,
          accountId: scope.accountId
        })
      },
      requestApproval: async (action, summary) => {
        const decision = await input.requestExternalApproval(input.origin, action, summary)
        return decision.approved
      }
    })
  try {
    return await requestShield()
  } catch (error) {
    if (!isShieldUnlockRetryError(error)) throw error
    await input.promptUnlock()
    await rehydrateWalletStore()
    return await requestShield()
  }
}
