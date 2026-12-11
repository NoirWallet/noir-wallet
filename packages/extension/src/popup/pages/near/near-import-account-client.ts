export interface NearImportNamedAccountView {
  readonly accountId: string
  readonly balanceYocto: string | null
  readonly alreadyImported: boolean
  readonly mlDsaFullAccess: boolean
}

export type NearImportBoundImplicitAccountView = NearImportNamedAccountView

export interface NearImportExistingAccount {
  readonly walletId: string
  readonly accountId: string
}

export interface NearImportAccountPageData {
  readonly network: 'mainnet' | 'testnet'
  readonly implicitAddress: string
  readonly implicitExists: boolean
  readonly implicitBalanceYocto: string | null
  readonly implicitAlreadyImported: boolean
  readonly implicitMlDsaFullAccess: boolean | null
  readonly implicitEd25519FullAccess: boolean | null
  readonly truncated: boolean
  readonly namedAccounts: readonly NearImportNamedAccountView[]
  readonly boundImplicitAccounts: readonly NearImportBoundImplicitAccountView[]
  readonly existingAccount: NearImportExistingAccount | null
}

export async function requestNearImportAccountDiscover(input: {
  readonly walletId: string
  readonly accountId: string
  readonly wordCount: 12 | 24
}): Promise<NearImportAccountPageData | null> {
  const response = await chrome.runtime.sendMessage({
    type: 'NEAR_IMPORT_ACCOUNT_DISCOVER',
    walletId: input.walletId,
    accountId: input.accountId,
    wordCount: input.wordCount
  })
  return readDiscovery(response)
}

export async function requestNearImportAccountDiscoverPhrase(input: {
  readonly mnemonic: string
  readonly wordCount: 12 | 24
}): Promise<NearImportAccountPageData | null> {
  const response = await chrome.runtime.sendMessage({
    type: 'NEAR_IMPORT_ACCOUNT_DISCOVER_PHRASE',
    mnemonic: input.mnemonic,
    wordCount: input.wordCount
  })
  return readDiscovery(response)
}

export async function requestNearImportAccountCommit(input: {
  readonly walletId: string
  readonly accountId: string
  readonly wordCount: 12 | 24
  readonly selection: 'implicit' | 'named' | 'bound-implicit'
  readonly nearAccountId: string
  readonly mlDsaFullAccess: boolean
}): Promise<'committed' | 'unavailable'> {
  const response = await chrome.runtime.sendMessage({
    type: 'NEAR_IMPORT_ACCOUNT_COMMIT',
    walletId: input.walletId,
    accountId: input.accountId,
    wordCount: input.wordCount,
    selection: input.selection,
    nearAccountId: input.nearAccountId,
    mlDsaFullAccess: input.mlDsaFullAccess
  })
  return readCommit(response)
}

function readDiscovery(value: unknown): NearImportAccountPageData | null {
  const result = readResult(value)
  if (!result || result.status !== 'ready') return null
  if (result.network !== 'mainnet' && result.network !== 'testnet') return null
  if (typeof result.implicitAddress !== 'string' || result.implicitAddress.length === 0) return null
  if (typeof result.implicitExists !== 'boolean') return null
  if (result.implicitBalanceYocto !== null && !isYocto(result.implicitBalanceYocto)) return null
  if (typeof result.implicitAlreadyImported !== 'boolean') return null
  if (
    result.implicitMlDsaFullAccess !== null &&
    typeof result.implicitMlDsaFullAccess !== 'boolean'
  ) {
    return null
  }
  if (result.implicitExists && result.implicitMlDsaFullAccess === null) return null
  if (
    result.implicitEd25519FullAccess !== null &&
    typeof result.implicitEd25519FullAccess !== 'boolean'
  ) {
    return null
  }
  if (result.implicitExists && result.implicitEd25519FullAccess === null) return null
  if (
    typeof result.truncated !== 'boolean' ||
    !Array.isArray(result.namedAccounts) ||
    !Array.isArray(result.boundImplicitAccounts)
  ) {
    return null
  }
  const existingAccount = readExistingAccount(result.existingAccount)
  if (existingAccount === undefined) return null
  const namedAccounts = readImportAccounts(result.namedAccounts)
  const boundImplicitAccounts = readImportAccounts(result.boundImplicitAccounts)
  if (!namedAccounts || !boundImplicitAccounts) return null
  return {
    network: result.network,
    implicitAddress: result.implicitAddress,
    implicitExists: result.implicitExists,
    implicitBalanceYocto: result.implicitBalanceYocto,
    implicitAlreadyImported: result.implicitAlreadyImported,
    implicitMlDsaFullAccess: result.implicitMlDsaFullAccess,
    implicitEd25519FullAccess: result.implicitEd25519FullAccess,
    truncated: result.truncated,
    namedAccounts,
    boundImplicitAccounts,
    existingAccount
  }
}

function readImportAccounts(value: readonly unknown[]): NearImportNamedAccountView[] | null {
  const accounts: NearImportNamedAccountView[] = []
  for (const account of value) {
    const parsed = readNamedAccount(account)
    if (!parsed) return null
    accounts.push(parsed)
  }
  return accounts
}

function readExistingAccount(value: unknown): NearImportExistingAccount | null | undefined {
  if (value === undefined || value === null) return null
  if (typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  if (
    typeof record.walletId !== 'string' ||
    typeof record.accountId !== 'string' ||
    record.walletId.length === 0 ||
    record.accountId.length === 0 ||
    record.walletId.trim() !== record.walletId ||
    record.accountId.trim() !== record.accountId
  ) {
    return undefined
  }
  return { walletId: record.walletId, accountId: record.accountId }
}

function readCommit(value: unknown): 'committed' | 'unavailable' {
  const result = readResult(value)
  return result?.status === 'committed' ? 'committed' : 'unavailable'
}

function readNamedAccount(value: unknown): NearImportNamedAccountView | null {
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  if (typeof record.accountId !== 'string' || record.accountId.length === 0) return null
  if (record.balanceYocto !== null && !isYocto(record.balanceYocto)) return null
  if (typeof record.alreadyImported !== 'boolean' || typeof record.mlDsaFullAccess !== 'boolean') {
    return null
  }
  return {
    accountId: record.accountId,
    balanceYocto: record.balanceYocto,
    alreadyImported: record.alreadyImported,
    mlDsaFullAccess: record.mlDsaFullAccess
  }
}

function readResult(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || !('result' in value)) return null
  const result = value.result
  if (typeof result !== 'object' || result === null) return null
  return result as Record<string, unknown>
}

function isYocto(value: unknown): value is string {
  return typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value)
}
