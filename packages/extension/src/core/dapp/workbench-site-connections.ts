import type { AccountRef, ConnectedDApp } from './dapp-manager'

/** A workbench connection, kept apart from dApp connections. */
export interface WorkbenchSiteGrant {
  readonly origin: string
  readonly keyDomainId: string
  readonly accountId: string
}

/** Wallet connection list entry. Workbench connections are stored apart from dApp connections. */
export type WalletConnectedDApp = ConnectedDApp & {
  readonly workbenchAccounts?: readonly AccountRef[]
}

/**
 * Lists sites connected to the workbench beside regular connections, so the wallet can disconnect
 * them. Grants must already be filtered to the active network.
 */
export function mergeWorkbenchSiteGrants(
  connections: readonly ConnectedDApp[],
  grants: readonly WorkbenchSiteGrant[]
): WalletConnectedDApp[] {
  const accountsByOrigin = new Map<string, AccountRef[]>()
  for (const grant of grants) {
    const accounts = accountsByOrigin.get(grant.origin) ?? []
    if (
      !accounts.some(
        account => account.walletId === grant.keyDomainId && account.accountId === grant.accountId
      )
    ) {
      accounts.push({ walletId: grant.keyDomainId, accountId: grant.accountId })
    }
    accountsByOrigin.set(grant.origin, accounts)
  }
  const merged: WalletConnectedDApp[] = connections.map(connection => {
    const workbenchAccounts = accountsByOrigin.get(connection.origin)
    return workbenchAccounts ? { ...connection, workbenchAccounts } : connection
  })
  const connected = new Set(connections.map(connection => connection.origin))
  for (const [origin, workbenchAccounts] of accountsByOrigin) {
    if (connected.has(origin)) continue
    const host = new URL(origin).host
    merged.push({
      id: `workbench:${origin}`,
      name: host,
      host,
      origin,
      favicon: '',
      connectedAt: 0,
      lastActiveAt: 0,
      workbenchAccounts
    })
  }
  return merged
}
