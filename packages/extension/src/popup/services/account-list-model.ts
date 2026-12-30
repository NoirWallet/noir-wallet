import type { AccountPortfolioValueSnapshot } from '@/core/wallet/account-portfolio-value'
import { matchesAccountSearch } from '@/lib/account-search'
import { safeBig } from '@/lib/big'
import { formatWalletName, getAccountDisplayName } from '@/lib/format'
import { buildAccountKey } from '@/store/account-data-store'
import { isAccountProjected } from '@/core/wallet/account-network-selection'
import type { AccountData, WalletItem, ZcashBalance } from '@/types'
import type {
  AccountNetworksCatalogView,
  AccountNetworksView,
  AccountNetworkView
} from './account-networks-client'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import {
  importedAccountFlags,
  type ImportedAccountPreferences
} from '@/core/wallet/imported-account-preferences'

export {
  importedAccountFlags,
  importedAccountPreferenceKeys
} from '@/core/wallet/imported-account-preferences'

export interface AccountListItem {
  readonly nativeAccount?: AccountNetworksView
  readonly id: string
  readonly name: string
  readonly addresses: readonly Readonly<{ address: string }>[]
  readonly isPinned: boolean
  readonly isHidden: boolean
  readonly walletId: string
  readonly walletName: string
}

export type RegularAccountItem =
  | Readonly<{ kind: 'retained'; wallet: WalletItem; account: AccountData }>
  | Readonly<{ kind: 'native'; account: AccountNetworksView }>

export type WalletAddAccountAction = Readonly<{ kind: 'software'; walletId: string }>

export interface RegularAccountEntry {
  readonly kind: 'wallet' | 'private-key' | 'ledger'
  readonly id: string
  readonly walletId: string | null
  readonly displayName: string
  readonly hardwareVendor: string | null
  readonly addAccount: WalletAddAccountAction | null
  readonly accounts: readonly RegularAccountItem[]
}

export interface SwitcherAccount {
  readonly walletId: string
  readonly accountId: string
  readonly name: string
  readonly networks: readonly AccountNetworkView[]
  readonly walletSourceKind: 'software' | 'private-key' | 'hardware'
  readonly active: boolean
}

export interface SwitcherGroup {
  readonly id: string
  readonly name: string
  readonly accounts: readonly SwitcherAccount[]
}

interface AccountDisplayOrder {
  readonly isPinned: boolean
  readonly createdAt: number
  readonly accountIndex: number
}

function compareAccountDisplayOrder(left: AccountDisplayOrder, right: AccountDisplayOrder): number {
  return (
    Number(right.isPinned) - Number(left.isPinned) ||
    left.createdAt - right.createdAt ||
    (left.accountIndex ?? 0) - (right.accountIndex ?? 0)
  )
}

function isLedgerCatalogAccount(account: {
  readonly walletSource: {
    readonly kind: string
    readonly hardware?: { readonly vendor?: string }
  }
}): boolean {
  return (
    account.walletSource.kind === 'hardware' && account.walletSource.hardware?.vendor === 'ledger'
  )
}

function isLedgerRetainedWallet(wallet: { readonly keySource?: string } | undefined): boolean {
  return wallet?.keySource === 'ledger'
}

function catalogSwitcherGroupId(account: AccountNetworksView): string {
  if (account.walletSource.kind === 'private-key') return 'private-keys'
  if (isLedgerCatalogAccount(account)) return 'ledger'
  return `wallet:${account.walletId}`
}

function catalogSwitcherGroupName(account: AccountNetworksView): string {
  if (account.walletSource.kind === 'private-key') return 'Imported Private Keys'
  if (isLedgerCatalogAccount(account)) return 'Ledger Wallet'
  return account.walletDisplayName
}

export function catalogAccountDisplayName(
  account: AccountNetworksView,
  accountDisplayNames: Readonly<Record<string, string>>
) {
  return getAccountDisplayName(
    account.walletId,
    account.accountId,
    account.walletSource.kind === 'private-key' && account.accountDisplayName === 'Account 1'
      ? account.walletDisplayName
      : account.accountDisplayName,
    accountDisplayNames
  )
}

export function buildAccountSwitcherGroups(input: {
  readonly importedAccountPreferences?: ImportedAccountPreferences
  readonly wallets: WalletItem[]
  readonly catalogAccounts: readonly AccountNetworksView[]
  readonly accountDisplayNames: Readonly<Record<string, string>>
  readonly currentWalletId: string | null
  readonly currentAccountId: string | null
}): readonly SwitcherGroup[] {
  const { wallets, catalogAccounts, accountDisplayNames, currentWalletId, currentAccountId } = input
  const hasRetainedSelection = Boolean(currentWalletId && currentAccountId)
  const groups = new Map<string, { name: string; createdAt: number; accounts: SwitcherAccount[] }>()
  const accountOrder = new Map<string, AccountDisplayOrder>()
  const pinnedAccounts: SwitcherAccount[] = []
  const retainedWalletIds = new Set(wallets.map(wallet => wallet.id))
  const catalogByKey = new Map(
    catalogAccounts.map(account => [accountListKey(account.walletId, account.accountId), account])
  )
  const retained = new Set<string>()
  for (const wallet of wallets) {
    const ledger = isLedgerRetainedWallet(wallet)
    const groupId = ledger ? 'ledger' : `wallet:${wallet.id}`
    const group = groups.get(groupId) ?? {
      name: ledger ? 'Ledger Wallet' : formatWalletName(wallet, wallets),
      createdAt: wallet.createdAt,
      accounts: [] as SwitcherAccount[]
    }
    group.createdAt = Math.min(group.createdAt, wallet.createdAt)
    for (const account of wallet.accounts) {
      const key = accountListKey(wallet.id, account.id)
      retained.add(key)
      if (account.isHidden || !isAccountProjected(wallet, account)) continue
      accountOrder.set(key, {
        isPinned: Boolean(account.isPinned),
        createdAt: wallet.createdAt,
        accountIndex: account.derivationIndex
      })
      const catalogAccount = catalogByKey.get(key)
      const item = {
        walletId: wallet.id,
        accountId: account.id,
        name: getAccountDisplayName(wallet.id, account.id, account.name, accountDisplayNames),
        networks: catalogAccount?.networks ?? [],
        walletSourceKind: catalogAccount?.walletSource.kind ?? (ledger ? 'hardware' : 'software'),
        active: wallet.id === currentWalletId && account.id === currentAccountId
      }
      if (account.isPinned) pinnedAccounts.push(item)
      else group.accounts.push(item)
    }
    groups.set(groupId, group)
  }
  for (const account of catalogAccounts) {
    if (retained.has(accountListKey(account.walletId, account.accountId))) continue
    const flags = importedAccountFlags(
      account.walletId,
      account.accountId,
      input.importedAccountPreferences
    )
    if (flags.isHidden) continue
    const groupId = catalogSwitcherGroupId(account)
    const group = groups.get(groupId) ?? {
      name: catalogSwitcherGroupName(account),
      createdAt: account.walletCreatedAt ?? Number.MAX_SAFE_INTEGER,
      accounts: []
    }
    if (!retainedWalletIds.has(account.walletId)) {
      group.createdAt = Math.min(
        group.createdAt,
        account.walletCreatedAt ?? Number.MAX_SAFE_INTEGER
      )
    }
    accountOrder.set(accountListKey(account.walletId, account.accountId), {
      isPinned: flags.isPinned,
      createdAt: account.walletCreatedAt ?? Number.MAX_SAFE_INTEGER,
      accountIndex: account.accountIndex
    })
    const item = {
      walletId: account.walletId,
      accountId: account.accountId,
      name: catalogAccountDisplayName(account, accountDisplayNames),
      networks: account.networks,
      walletSourceKind: account.walletSource.kind,
      active: account.active && !hasRetainedSelection
    }
    if (flags.isPinned) pinnedAccounts.push(item)
    else group.accounts.push(item)
    groups.set(groupId, group)
  }
  const sortAccounts = (accounts: SwitcherAccount[]) =>
    accounts.sort((left, right) =>
      compareAccountDisplayOrder(
        accountOrder.get(accountListKey(left.walletId, left.accountId))!,
        accountOrder.get(accountListKey(right.walletId, right.accountId))!
      )
    )
  const regularGroups = [...groups]
    .filter(([, group]) => group.accounts.length > 0)
    .sort(([, left], [, right]) =>
      compareAccountDisplayOrder(
        { isPinned: false, createdAt: left.createdAt, accountIndex: 0 },
        { isPinned: false, createdAt: right.createdAt, accountIndex: 0 }
      )
    )
    .map(([id, group]) => ({
      id,
      name: group.name,
      accounts: sortAccounts(group.accounts)
    }))
  return pinnedAccounts.length
    ? [{ id: 'pinned', name: 'Pinned', accounts: sortAccounts(pinnedAccounts) }, ...regularGroups]
    : regularGroups
}

export function accountListKey(walletId: string, accountId: string): string {
  return `${walletId}:${accountId}`
}

export function hasAccountMenuAddAction(
  wallet: WalletItem,
  action: WalletAddAccountAction | undefined
): boolean {
  return (
    action?.walletId === wallet.id &&
    !isZcashHardwareKeySource(wallet.keySource) &&
    wallet.accounts.length > 0 &&
    wallet.accounts.every(account => account.isPinned || account.isHidden)
  )
}

function catalogAddresses(account: AccountNetworksView | undefined): readonly string[] {
  return (
    account?.networks.flatMap(network => [
      ...network.addresses.map(address => address.value),
      ...(network.privateExecutionAddress ? [network.privateExecutionAddress] : [])
    ]) ?? []
  )
}

function uniqueSearchAddresses(addresses: readonly string[]): AccountListItem['addresses'] {
  const seen = new Set<string>()
  return addresses.flatMap(address => {
    const key = address.toLowerCase()
    if (!key || seen.has(key)) return []
    seen.add(key)
    return [{ address }]
  })
}

export function resolveAccountPortfolioValue(
  walletId: string,
  accountId: string,
  network: 'mainnet' | 'testnet',
  portfolioValues: ReadonlyMap<string, AccountPortfolioValueSnapshot>,
  zcashBalances: ReadonlyMap<string, ZcashBalance>,
  zecPrice: number
): AccountPortfolioValueSnapshot | null {
  const key = buildAccountKey(network, walletId, accountId)
  const snapshot = portfolioValues.get(key)
  if (snapshot) return snapshot.complete || snapshot.totalUsd !== '0' ? snapshot : null
  const balance = zcashBalances.get(key)
  if (!balance || zecPrice <= 0) return null
  const totalUsd = safeBig(balance.total).times(zecPrice)
  if (totalUsd.eq(0)) return null
  return Object.freeze({
    valuationBasis: 'wallet-assets-v2',
    totalUsd: totalUsd.toFixed(),
    updatedAt: 0,
    complete: false
  })
}

export function buildVisibleAccountList(input: {
  readonly importedAccountPreferences?: ImportedAccountPreferences
  readonly wallets: WalletItem[]
  readonly accountDisplayNames: Record<string, string>
  readonly nativeAccounts: AccountNetworksCatalogView['accounts']
  readonly searchQuery: string
}): Readonly<{
  filteredAccounts: readonly AccountListItem[]
  filteredAccountKeys: ReadonlySet<string>
  pinnedAccounts: readonly AccountListItem[]
  hiddenAccounts: readonly AccountListItem[]
  nativeAccounts: AccountNetworksCatalogView['accounts']
  regularEntries: readonly RegularAccountEntry[]
  walletAddAccountActions: ReadonlyMap<string, WalletAddAccountAction>
}> {
  const catalogByWallet = new Map<string, AccountNetworksView[]>()
  for (const account of input.nativeAccounts) {
    const accounts = catalogByWallet.get(account.walletId) ?? []
    accounts.push(account)
    catalogByWallet.set(account.walletId, accounts)
  }
  const walletAddAccountActions = new Map<string, WalletAddAccountAction>()
  for (const wallet of input.wallets) {
    const catalogSource = catalogByWallet.get(wallet.id)?.[0]?.walletSource.kind
    if (
      !isZcashHardwareKeySource(wallet.keySource) &&
      catalogSource !== 'hardware' &&
      catalogSource !== 'private-key'
    ) {
      walletAddAccountActions.set(wallet.id, { kind: 'software', walletId: wallet.id })
    }
  }
  const catalogByAccount = new Map(
    input.nativeAccounts.map(account => [
      accountListKey(account.walletId, account.accountId),
      account
    ])
  )
  const accounts: AccountListItem[] = input.wallets.flatMap(wallet =>
    wallet.accounts
      .filter(account => isAccountProjected(wallet, account))
      .map(account => ({
        id: account.id,
        name: getAccountDisplayName(wallet.id, account.id, account.name, input.accountDisplayNames),
        addresses: Object.freeze(
          uniqueSearchAddresses([
            account.addresses.shielded,
            account.addresses.transparent,
            account.addresses.bonsai ?? '',
            ...catalogAddresses(catalogByAccount.get(accountListKey(wallet.id, account.id)))
          ])
        ),
        isPinned: account.isPinned || false,
        isHidden: account.isHidden || false,
        walletId: wallet.id,
        walletName: formatWalletName(wallet, input.wallets)
      }))
  )
  const filteredAccounts = accounts.filter(account =>
    matchesAccountSearch(account, input.searchQuery)
  )
  const accountOrder = new Map(
    input.wallets.flatMap(wallet =>
      wallet.accounts.map(
        account =>
          [
            accountListKey(wallet.id, account.id),
            {
              isPinned: Boolean(account.isPinned),
              createdAt: wallet.createdAt,
              accountIndex: account.derivationIndex
            }
          ] as const
      )
    )
  )
  const sortedAccounts = [...filteredAccounts]
  const query = input.searchQuery.trim().toLowerCase()
  const nativeAccounts = input.nativeAccounts
    .filter(account => {
      if (accountOrder.has(accountListKey(account.walletId, account.accountId))) return false
      return (
        !query ||
        account.accountDisplayName.toLowerCase().includes(query) ||
        account.walletDisplayName.toLowerCase().includes(query) ||
        (account.walletSource.kind === 'private-key' && 'imported private key'.includes(query)) ||
        account.networks.some(network => network.chain.displayName.toLowerCase().includes(query)) ||
        catalogAddresses(account).some(address => address.toLowerCase().includes(query))
      )
    })
    .map(account => ({
      ...account,
      accountDisplayName: catalogAccountDisplayName(account, input.accountDisplayNames)
    }))
  const filteredAccountKeys = new Set(
    filteredAccounts.map(account => accountListKey(account.walletId, account.id))
  )
  const groups = new Map<
    string,
    Omit<RegularAccountEntry, 'accounts'> & {
      createdAt: number
      accounts: RegularAccountItem[]
    }
  >()
  const retainedWallets = new Map(input.wallets.map(wallet => [wallet.id, wallet]))
  const ensureLedgerGroup = (createdAt: number) => {
    const id = 'ledger'
    let group = groups.get(id)
    if (!group) {
      group = {
        kind: 'ledger',
        id,
        walletId: null,
        displayName: 'Ledger Wallet',
        hardwareVendor: 'ledger',
        addAccount: null,
        createdAt,
        accounts: []
      }
      groups.set(id, group)
    }
    group.createdAt = Math.min(group.createdAt, createdAt)
    return group
  }
  const ensureWalletGroup = (walletId: string, catalog?: AccountNetworksView) => {
    const id = `wallet:${walletId}`
    const existing = groups.get(id)
    if (existing) return existing
    const wallet = retainedWallets.get(walletId)
    const hardwareVendor =
      catalog?.walletSource.kind === 'hardware'
        ? catalog.walletSource.hardware.vendor
        : wallet && isZcashHardwareKeySource(wallet.keySource)
          ? wallet.keySource
          : null
    const group = {
      kind: 'wallet' as const,
      id,
      walletId,
      displayName: wallet
        ? formatWalletName(wallet, input.wallets)
        : (catalog?.walletDisplayName ?? ''),
      hardwareVendor,
      addAccount: walletAddAccountActions.get(walletId) ?? null,
      createdAt: wallet?.createdAt ?? catalog?.walletCreatedAt ?? Number.MAX_SAFE_INTEGER,
      accounts: [] as RegularAccountItem[]
    }
    groups.set(id, group)
    return group
  }
  for (const wallet of input.wallets) {
    for (const account of wallet.accounts) {
      if (
        account.isPinned ||
        account.isHidden ||
        !filteredAccountKeys.has(accountListKey(wallet.id, account.id))
      )
        continue
      const catalog = catalogByAccount.get(accountListKey(wallet.id, account.id))
      if (isLedgerRetainedWallet(wallet) || (catalog && isLedgerCatalogAccount(catalog))) {
        ensureLedgerGroup(wallet.createdAt).accounts.push({ kind: 'retained', wallet, account })
        continue
      }
      ensureWalletGroup(wallet.id, catalog).accounts.push({ kind: 'retained', wallet, account })
    }
  }
  for (const account of nativeAccounts) {
    const flags = importedAccountFlags(
      account.walletId,
      account.accountId,
      input.importedAccountPreferences
    )
    if (flags.isHidden || flags.isPinned) {
      accountOrder.set(accountListKey(account.walletId, account.accountId), {
        isPinned: flags.isPinned,
        createdAt: account.walletCreatedAt ?? Number.MAX_SAFE_INTEGER,
        accountIndex: account.accountIndex
      })
      sortedAccounts.push({
        nativeAccount: account,
        id: account.accountId,
        walletId: account.walletId,
        name: account.accountDisplayName,
        walletName: account.walletDisplayName,
        addresses: uniqueSearchAddresses(catalogAddresses(account)),
        ...flags
      })
      continue
    }
    if (isLedgerCatalogAccount(account)) {
      ensureLedgerGroup(account.walletCreatedAt ?? Number.MAX_SAFE_INTEGER).accounts.push({
        kind: 'native',
        account
      })
      continue
    }
    if (account.walletSource.kind !== 'private-key') {
      ensureWalletGroup(account.walletId, account).accounts.push({ kind: 'native', account })
      continue
    }
    const id = 'private-keys'
    let group = groups.get(id)
    if (!group) {
      group = {
        kind: 'private-key',
        id,
        walletId: null,
        displayName: 'Imported Private Keys',
        hardwareVendor: null,
        addAccount: null,
        createdAt: Number.MAX_SAFE_INTEGER,
        accounts: []
      }
      groups.set(id, group)
    }
    group.createdAt = Math.min(group.createdAt, account.walletCreatedAt ?? Number.MAX_SAFE_INTEGER)
    group.accounts.push({ kind: 'native', account })
  }
  sortedAccounts.sort(
    (left, right) =>
      compareAccountDisplayOrder(
        accountOrder.get(accountListKey(left.walletId, left.id))!,
        accountOrder.get(accountListKey(right.walletId, right.id))!
      ) || Number(left.isHidden) - Number(right.isHidden)
  )
  const regularEntries = [...groups.values()]
    .sort((left, right) =>
      compareAccountDisplayOrder(
        { isPinned: false, createdAt: left.createdAt, accountIndex: 0 },
        { isPinned: false, createdAt: right.createdAt, accountIndex: 0 }
      )
    )
    .map(({ createdAt: _createdAt, ...group }) => {
      if (group.kind === 'private-key' || group.kind === 'ledger') {
        group.accounts.sort((left, right) => {
          const leftCreated =
            left.kind === 'retained'
              ? left.wallet.createdAt
              : (left.account.walletCreatedAt ?? Number.MAX_SAFE_INTEGER)
          const rightCreated =
            right.kind === 'retained'
              ? right.wallet.createdAt
              : (right.account.walletCreatedAt ?? Number.MAX_SAFE_INTEGER)
          const leftIndex =
            left.kind === 'retained' ? left.account.derivationIndex : left.account.accountIndex
          const rightIndex =
            right.kind === 'retained' ? right.account.derivationIndex : right.account.accountIndex
          return leftCreated - rightCreated || (leftIndex ?? 0) - (rightIndex ?? 0)
        })
      } else {
        group.accounts.sort(
          (left, right) =>
            (left.kind === 'retained' ? left.account.derivationIndex : left.account.accountIndex) -
            (right.kind === 'retained' ? right.account.derivationIndex : right.account.accountIndex)
        )
      }
      return Object.freeze({ ...group, accounts: Object.freeze(group.accounts) })
    })
  return Object.freeze({
    filteredAccounts: Object.freeze(filteredAccounts),
    filteredAccountKeys,
    pinnedAccounts: Object.freeze(
      sortedAccounts.filter(account => account.isPinned && !account.isHidden)
    ),
    hiddenAccounts: Object.freeze(sortedAccounts.filter(account => account.isHidden)),
    nativeAccounts: Object.freeze(nativeAccounts),
    walletAddAccountActions,
    regularEntries: Object.freeze(regularEntries)
  })
}
