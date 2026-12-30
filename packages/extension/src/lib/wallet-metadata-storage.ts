import type { Network, WalletItem } from '@/types'
import {
  firstProjectedAccount,
  isAccountChainEnabled,
  isAccountNetworkEnabled,
  parseSelectedChainIds,
  parseSelectedNetworkFamilies,
  type AccountNetworkFamily
} from '@/core/wallet/account-network-selection'
import { NEAR_CHAIN_FEATURE_FLAG } from '@/config/multichain-feature-flags'
import { readEnabledChainFeatureFlags } from '@/config/enabled-chain-feature-flags'

export const WALLET_STATE_KEY = 'wallet_state'
const NEAR_SELECTION_BACKFILL_KEY = 'wallet_near_selection_backfill'
export const DELETED_WALLETS_KEY = 'wallet_deleted_ids'
const DELETED_WALLET_RECORDS_KEY = 'wallet_deleted_records'
const DELETED_ACCOUNTS_KEY = 'wallet_deleted_account_keys'
const DELETED_ACCOUNT_INDEXES_KEY = 'wallet_deleted_account_indexes'
const PENDING_ACCOUNT_CLEANUP_KEY = 'wallet_pending_account_cleanup'
const LEGACY_PENDING_CLEANUP_KEY = 'wallet_cleanup_pending_ids'
const METADATA_LOCK = 'noir-wallet-metadata'
const HYDRATION_LOCK = 'noir-wallet-hydration'

interface WalletSnapshot {
  version?: number
  state: {
    wallets: WalletItem[]
    currentWalletId?: string | null
    currentAccountId?: string | null
    accountDisplayNames?: Record<string, string>
    [key: string]: unknown
  }
}

export { parseSnapshot as parseWalletSnapshot }

function parseSnapshot(value: unknown): WalletSnapshot | null {
  if (value == null) return null
  const parsed: unknown = typeof value === 'string' ? JSON.parse(value) : value
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !('state' in parsed) ||
    !parsed.state ||
    typeof parsed.state !== 'object' ||
    !('wallets' in parsed.state) ||
    !Array.isArray(parsed.state.wallets) ||
    !parsed.state.wallets.every(
      wallet => wallet && typeof wallet.id === 'string' && Array.isArray(wallet.accounts)
    )
  ) {
    throw new Error('Wallet metadata is unavailable')
  }
  return parsed as WalletSnapshot
}

export function parseDeletedIds(value: unknown): Set<string> {
  if (value == null) return new Set()
  if (!Array.isArray(value) || !value.every(id => typeof id === 'string')) {
    throw new Error('Wallet deletion records are unavailable')
  }
  return new Set(value)
}

type WalletDeletion = string[] | { accountIds: string[]; credentialGenerationId: string }
type AccountDeletion = number | { derivationIndex: number; credentialGenerationId: string }

export function parseDeletionRecords(value: unknown): Record<string, WalletDeletion> {
  if (value == null) return {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Wallet deletion records are unavailable')
  }
  const records = value as Record<string, WalletDeletion>
  for (const [id, record] of Object.entries(records)) {
    const accountIds = Array.isArray(record) ? record : record?.accountIds
    if (
      !id ||
      !Array.isArray(accountIds) ||
      !accountIds.every(accountId => typeof accountId === 'string' && accountId.length > 0) ||
      (!Array.isArray(record) &&
        (typeof record.credentialGenerationId !== 'string' || !record.credentialGenerationId))
    ) {
      throw new Error('Wallet deletion records are unavailable')
    }
  }
  return records
}

export function parsePendingAccounts(value: unknown): Record<string, AccountDeletion> {
  if (value == null) return {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Pending account cleanup records are unavailable')
  }
  const records = value as Record<string, AccountDeletion>
  for (const [key, record] of Object.entries(records)) {
    const index = typeof record === 'number' ? record : record?.derivationIndex
    if (
      !/^(mainnet|testnet)_[^_]+_.+$/.test(key) ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      (typeof record !== 'number' &&
        (typeof record.credentialGenerationId !== 'string' || !record.credentialGenerationId))
    ) {
      throw new Error('Pending account cleanup records are unavailable')
    }
  }
  return records
}

function accountDeleted(deletedAccounts: Set<string>, walletId: string, accountId: string) {
  return (
    deletedAccounts.has(`mainnet_${walletId}_${accountId}`) ||
    deletedAccounts.has(`testnet_${walletId}_${accountId}`)
  )
}

export async function readAccountDeletionFilter() {
  const saved = await chrome.storage.local.get([DELETED_WALLETS_KEY, DELETED_ACCOUNTS_KEY])
  const wallets = parseDeletedIds(saved[DELETED_WALLETS_KEY])
  const accounts = parseDeletedIds(saved[DELETED_ACCOUNTS_KEY])
  return (walletId: string, accountId: string) =>
    wallets.has(walletId) || accountDeleted(accounts, walletId, accountId)
}

function filterDeleted(
  snapshot: WalletSnapshot,
  deleted: Set<string>,
  deletedAccounts: Set<string> = new Set()
): WalletSnapshot {
  const wallets = snapshot.state.wallets
    .filter(wallet => !deleted.has(wallet.id))
    .map(wallet => ({
      ...wallet,
      accounts: wallet.accounts.filter(
        account => !accountDeleted(deletedAccounts, wallet.id, account.id)
      )
    }))
  const state = { ...snapshot.state, wallets }
  if (
    state.currentWalletId &&
    !wallets
      .find(wallet => wallet.id === state.currentWalletId)
      ?.accounts.some(account => account.id === state.currentAccountId)
  ) {
    const next = firstProjectedAccount(wallets)
    state.currentWalletId = next?.walletId ?? null
    state.currentAccountId = next?.accountId ?? null
  }
  if (state.accountDisplayNames) {
    state.accountDisplayNames = Object.fromEntries(
      Object.entries(state.accountDisplayNames).filter(
        ([key]) =>
          ![...deleted].some(id => key.startsWith(`${id}_`)) &&
          ![...deletedAccounts].some(accountKey => {
            const suffix = accountKey.replace(/^(mainnet|testnet)_/, '')
            return key === suffix
          })
      )
    )
  }
  return { ...snapshot, state }
}

function preserveBackupVerification(
  incoming: WalletSnapshot,
  current: WalletSnapshot | null
): WalletSnapshot {
  if (!current) return incoming
  const prior = new Map(current.state.wallets.map(wallet => [wallet.id, wallet]))
  return {
    ...incoming,
    state: {
      ...incoming.state,
      wallets: incoming.state.wallets.map(wallet => {
        const saved = prior.get(wallet.id)
        if (
          !saved ||
          saved.createdAt !== wallet.createdAt ||
          saved.seedPhraseKey !== wallet.seedPhraseKey
        ) {
          return wallet
        }
        const verifiedAt = Math.max(
          saved.secretPhraseBackupVerifiedAt ?? 0,
          wallet.secretPhraseBackupVerifiedAt ?? 0
        )
        return {
          ...wallet,
          ...(saved.secretPhraseOrigin === undefined
            ? {}
            : { secretPhraseOrigin: saved.secretPhraseOrigin }),
          ...(saved.secretPhraseCreationRevision === undefined
            ? {}
            : { secretPhraseCreationRevision: saved.secretPhraseCreationRevision }),
          ...(verifiedAt > 0 ? { secretPhraseBackupVerifiedAt: verifiedAt } : {})
        }
      })
    }
  }
}

function preserveRetainedNames(
  incoming: WalletSnapshot,
  current: WalletSnapshot | null
): WalletSnapshot {
  if (!current) return incoming
  const priorWallets = new Map(current.state.wallets.map(wallet => [wallet.id, wallet]))
  const priorDisplayNames = current.state.accountDisplayNames ?? {}
  const accountDisplayNames = { ...incoming.state.accountDisplayNames }
  const wallets = incoming.state.wallets.map(wallet => {
    const saved = priorWallets.get(wallet.id)
    if (
      !saved ||
      saved.createdAt !== wallet.createdAt ||
      saved.seedPhraseKey !== wallet.seedPhraseKey
    ) {
      return wallet
    }
    const priorAccounts = new Map(saved.accounts.map(account => [account.id, account]))
    return {
      ...wallet,
      name: saved.name,
      accounts: wallet.accounts.map(account => {
        const priorAccount = priorAccounts.get(account.id)
        if (!priorAccount) return account
        const key = `${wallet.id}_${account.id}`
        if (Object.prototype.hasOwnProperty.call(priorDisplayNames, key)) {
          accountDisplayNames[key] = priorDisplayNames[key]
        } else {
          delete accountDisplayNames[key]
        }
        return { ...account, name: priorAccount.name }
      })
    }
  })
  return {
    ...incoming,
    state: { ...incoming.state, wallets, accountDisplayNames }
  }
}

function preserveAccountNetworkMetadata(
  incoming: WalletSnapshot,
  current: WalletSnapshot | null
): WalletSnapshot {
  if (!current) return incoming
  const priorWallets = new Map(current.state.wallets.map(wallet => [wallet.id, wallet]))
  return {
    ...incoming,
    state: {
      ...incoming.state,
      wallets: incoming.state.wallets.map(wallet => {
        const saved = priorWallets.get(wallet.id)
        if (
          !saved ||
          saved.createdAt !== wallet.createdAt ||
          saved.seedPhraseKey !== wallet.seedPhraseKey
        ) {
          return wallet
        }
        const priorAccounts = new Map(saved.accounts.map(account => [account.id, account]))
        return {
          ...wallet,
          accounts: wallet.accounts.map(account => {
            const prior = priorAccounts.get(account.id)
            const requiresExplicitIncognitoSetup = prior?.requiresExplicitIncognitoSetup === true
            const merged = requiresExplicitIncognitoSetup
              ? { ...account, requiresExplicitIncognitoSetup: true as const }
              : account
            if (!prior?.networkSelections && !prior?.networkChainSelections) return merged
            const activeNetwork = incoming.state.currentNetwork
            const networkBirthdayHeights = { ...account.networkBirthdayHeights }
            for (const network of ['mainnet', 'testnet'] as const) {
              const savedSelection = prior.networkSelections?.[network]
              const incomingSelection = account.networkSelections?.[network]
              if (
                savedSelection &&
                (!incomingSelection ||
                  savedSelection.length !== incomingSelection.length ||
                  savedSelection.some(family => !incomingSelection.includes(family))) &&
                (prior.networkBirthdayHeights?.[network] ?? 0) > 0
              ) {
                networkBirthdayHeights[network] = prior.networkBirthdayHeights![network]
              }
            }
            return {
              ...merged,
              networkZcashHistoryConfigured: {
                ...account.networkZcashHistoryConfigured,
                ...prior.networkZcashHistoryConfigured
              },
              networkBirthdayHeights,
              ...((activeNetwork === 'mainnet' || activeNetwork === 'testnet') &&
              networkBirthdayHeights[activeNetwork] !== undefined
                ? { birthdayHeight: networkBirthdayHeights[activeNetwork] }
                : {}),
              networkSelections: {
                ...account.networkSelections,
                ...prior.networkSelections
              },
              networkChainSelections: {
                ...account.networkChainSelections,
                ...prior.networkChainSelections
              }
            }
          })
        }
      })
    }
  }
}

export async function withMetadataLock<T>(operation: () => Promise<T>): Promise<T> {
  if (!navigator.locks) throw new Error('Wallet storage coordination is unavailable')
  return navigator.locks.request(METADATA_LOCK, operation)
}

export function withUndeletedWalletAccountMetadata<T>(
  walletId: string,
  accountId: string,
  network: 'mainnet' | 'testnet',
  operation: () => Promise<T>
): Promise<T> {
  return withMetadataLock(async () => {
    const saved = await chrome.storage.local.get([DELETED_WALLETS_KEY, DELETED_ACCOUNTS_KEY])
    const deletedAccounts = parseDeletedIds(saved[DELETED_ACCOUNTS_KEY])
    if (
      parseDeletedIds(saved[DELETED_WALLETS_KEY]).has(walletId) ||
      deletedAccounts.has(`${network}_${walletId}_${accountId}`) ||
      deletedAccounts.has(
        `${network === 'mainnet' ? 'testnet' : 'mainnet'}_${walletId}_${accountId}`
      )
    ) {
      throw new Error('Wallet Account metadata is unavailable')
    }
    return operation()
  })
}

export function readWalletMetadata(): Promise<WalletSnapshot | null> {
  return withMetadataLock(async () => {
    const saved = await chrome.storage.local.get([
      WALLET_STATE_KEY,
      DELETED_WALLETS_KEY,
      DELETED_ACCOUNTS_KEY
    ])
    const snapshot = parseSnapshot(saved[WALLET_STATE_KEY])
    if (!snapshot) return null
    const excluded = parseDeletedIds(saved[DELETED_WALLETS_KEY])
    for (const wallet of snapshot.state.wallets) {
      if (wallet.needsReconnect) excluded.add(wallet.id)
    }
    return filterDeleted(snapshot, excluded, parseDeletedIds(saved[DELETED_ACCOUNTS_KEY]))
  })
}

function isSoftwareWalletMetadata(wallet: WalletItem): boolean {
  return wallet.keySource === undefined || wallet.keySource === 'software'
}

function nearSelectionDecisionKey(walletId: string, accountId: string): string {
  return `${walletId}\n${accountId}`
}

function parseNearSelectionDecisions(value: unknown): Set<string> {
  if (value == null) return new Set()
  if (
    !Array.isArray(value) ||
    !value.every(
      item =>
        typeof item === 'string' &&
        item.split('\n').length === 2 &&
        item.split('\n').every(part => part.length > 0)
    )
  ) {
    throw new Error('NEAR network selection records are unavailable')
  }
  return new Set(value)
}

function nearSelectionEnabled(): boolean {
  return readEnabledChainFeatureFlags().includes(NEAR_CHAIN_FEATURE_FLAG)
}

function rememberNearSelectionDecision(
  decided: Set<string>,
  walletId: string,
  accountId: string
): boolean {
  const key = nearSelectionDecisionKey(walletId, accountId)
  if (decided.has(key)) return false
  decided.add(key)
  return true
}

export function rememberSoftwareNearSelectionDecisions(wallet: WalletItem): Promise<void> {
  if (!nearSelectionEnabled() || !isSoftwareWalletMetadata(wallet)) return Promise.resolve()
  return withMetadataLock(async () => {
    const saved = await chrome.storage.local.get(NEAR_SELECTION_BACKFILL_KEY)
    const decided = parseNearSelectionDecisions(saved[NEAR_SELECTION_BACKFILL_KEY])
    let changed = false
    for (const account of wallet.accounts) {
      changed = rememberNearSelectionDecision(decided, wallet.id, account.id) || changed
    }
    if (!changed) return
    await chrome.storage.local.set({ [NEAR_SELECTION_BACKFILL_KEY]: [...decided] })
  })
}

export function selectRetainedReimportAccount(
  expectedWallet: Pick<WalletItem, 'id' | 'createdAt' | 'seedPhraseKey' | 'keySource'>,
  network: Network,
  isCurrent: () => boolean
): Promise<string> {
  return withMetadataLock(async () => {
    const saved = await chrome.storage.local.get([
      WALLET_STATE_KEY,
      DELETED_WALLETS_KEY,
      DELETED_ACCOUNTS_KEY,
      PENDING_ACCOUNT_CLEANUP_KEY,
      LEGACY_PENDING_CLEANUP_KEY
    ])
    const snapshot = parseSnapshot(saved[WALLET_STATE_KEY])
    const deletedWallets = parseDeletedIds(saved[DELETED_WALLETS_KEY])
    const pendingWallets = parseDeletedIds(saved[LEGACY_PENDING_CLEANUP_KEY])
    const unavailableAccounts = parseDeletedIds(saved[DELETED_ACCOUNTS_KEY])
    for (const key of Object.keys(parsePendingAccounts(saved[PENDING_ACCOUNT_CLEANUP_KEY]))) {
      unavailableAccounts.add(key)
    }
    const wallets = snapshot?.state.wallets ?? []
    const matches = wallets.filter(item => item.id === expectedWallet.id)
    const wallet = matches[0]
    if (
      !isCurrent() ||
      !snapshot ||
      (snapshot.state.currentNetwork ?? network) !== network ||
      matches.length !== 1 ||
      !validAccountList(wallet) ||
      pendingWallets.has(wallet.id) ||
      wallet.createdAt !== expectedWallet.createdAt ||
      wallet.seedPhraseKey !== expectedWallet.seedPhraseKey ||
      wallet.keySource !== expectedWallet.keySource ||
      !isSoftwareWalletMetadata(wallet)
    ) {
      throw new Error('Wallet changed or was removed. Please try again.')
    }
    if (
      wallets.some(
        item =>
          deletedWallets.has(item.id) ||
          item.accounts.some(account => accountDeleted(unavailableAccounts, item.id, account.id))
      )
    ) {
      throw new Error('Wallet metadata is awaiting cleanup. Please try again.')
    }
    const account = wallet.accounts.find(item => item.derivationIndex === 0) ?? wallet.accounts[0]
    if (
      snapshot.state.currentWalletId !== wallet.id ||
      snapshot.state.currentAccountId !== account.id
    ) {
      await chrome.storage.local.set({
        [WALLET_STATE_KEY]: {
          ...snapshot,
          state: { ...snapshot.state, currentWalletId: wallet.id, currentAccountId: account.id }
        }
      })
    }
    return account.id
  })
}

export async function isStoredAccountNetworkEnabled(
  walletId: string,
  accountId: string,
  network: Network,
  family: AccountNetworkFamily,
  chainId?: string
): Promise<boolean> {
  return isWalletNetworkEnabled(
    await readWalletMetadata(),
    walletId,
    accountId,
    network,
    family,
    chainId
  )
}

export function isWalletNetworkEnabled(
  snapshot: WalletSnapshot | null,
  walletId: string,
  accountId: string,
  network: Network,
  family: AccountNetworkFamily,
  chainId?: string
): boolean {
  const account = snapshot?.state.wallets
    .find(wallet => wallet.id === walletId)
    ?.accounts.find(item => item.id === accountId)
  if (!snapshot) throw new Error('Software Wallet Account metadata is unavailable')
  if (!account) return false
  return chainId
    ? isAccountChainEnabled(account, network, family, chainId)
    : isAccountNetworkEnabled(account, network, family)
}

export async function isStoredAccountNetworkEnabledForSource(
  source: { readonly kind: string },
  walletId: string,
  accountId: string,
  network: Network,
  family: AccountNetworkFamily,
  chainId?: string
): Promise<boolean> {
  if (source.kind === 'software')
    return isStoredAccountNetworkEnabled(walletId, accountId, network, family, chainId)
  return !(await readAccountDeletionFilter())(walletId, accountId)
}

export function writeWalletMetadata(value: unknown): Promise<void> {
  if (typeof window !== 'undefined') throw new Error('Only Background can save the wallet list')
  const snapshot = parseSnapshot(value)
  if (!snapshot) return Promise.reject(new Error('Wallet metadata is unavailable'))
  return withMetadataLock(async () => {
    const saved = await chrome.storage.local.get([
      WALLET_STATE_KEY,
      DELETED_WALLETS_KEY,
      DELETED_ACCOUNTS_KEY
    ])
    const current = parseSnapshot(saved[WALLET_STATE_KEY])
    const next = filterDeleted(
      preserveAccountNetworkMetadata(
        preserveRetainedNames(preserveBackupVerification(snapshot, current), current),
        current
      ),
      parseDeletedIds(saved[DELETED_WALLETS_KEY]),
      parseDeletedIds(saved[DELETED_ACCOUNTS_KEY])
    )
    const incoming = new Map(next.state.wallets.map(wallet => [wallet.id, wallet]))
    for (const wallet of current?.state.wallets ?? []) {
      const updated = incoming.get(wallet.id)
      if (wallet.needsReconnect && !updated) {
        next.state.wallets.push(wallet)
        continue
      }
      if (
        !updated ||
        wallet.needsReconnect ||
        wallet.accounts.some(
          account =>
            !updated.accounts.some(
              item => item.id === account.id && item.derivationIndex === account.derivationIndex
            )
        )
      )
        throw new Error('Wallet metadata changed. Please reload and try again.')
    }
    await chrome.storage.local.set({ [WALLET_STATE_KEY]: next })
  })
}

export function setAccountNetworkSelection(
  walletId: string,
  accountId: string,
  network: Network,
  families: readonly AccountNetworkFamily[],
  birthdayHeight?: number,
  chainIds?: readonly string[]
): Promise<void> {
  if (network !== 'mainnet' && network !== 'testnet') {
    return Promise.reject(new Error('Invalid wallet network'))
  }
  if (
    birthdayHeight !== undefined &&
    (!families.includes('zcash') ||
      !Number.isSafeInteger(birthdayHeight) ||
      birthdayHeight <= 0 ||
      birthdayHeight > 0xffffffff)
  ) {
    return Promise.reject(new Error('Invalid Zcash birthday height'))
  }
  const selected = parseSelectedNetworkFamilies(families)
  const selectedChains = chainIds === undefined ? undefined : parseSelectedChainIds(chainIds)
  return withUndeletedWalletAccountMetadata(walletId, accountId, network, async () => {
    const saved = await chrome.storage.local.get([WALLET_STATE_KEY, NEAR_SELECTION_BACKFILL_KEY])
    const snapshot = parseSnapshot(saved[WALLET_STATE_KEY])
    const wallet = snapshot?.state.wallets.find(item => item.id === walletId)
    if (!snapshot || !wallet?.accounts.some(account => account.id === accountId)) {
      throw new Error('Wallet Account metadata is unavailable')
    }
    const decided = nearSelectionEnabled()
      ? parseNearSelectionDecisions(saved[NEAR_SELECTION_BACKFILL_KEY])
      : null
    const decisionRecorded =
      decided !== null && rememberNearSelectionDecision(decided, walletId, accountId)
    await chrome.storage.local.set({
      ...(decisionRecorded ? { [NEAR_SELECTION_BACKFILL_KEY]: [...decided] } : {}),
      [WALLET_STATE_KEY]: {
        ...snapshot,
        state: {
          ...snapshot.state,
          wallets: snapshot.state.wallets.map(item =>
            item.id === walletId
              ? {
                  ...item,
                  accounts: item.accounts.map(account =>
                    account.id === accountId
                      ? {
                          ...account,
                          ...(!selected.includes('zcash') &&
                          isAccountNetworkEnabled(account, network, 'zcash')
                            ? {
                                networkZcashHistoryConfigured: {
                                  ...account.networkZcashHistoryConfigured,
                                  [network]: true
                                }
                              }
                            : {}),
                          networkSelections: {
                            ...account.networkSelections,
                            [network]: selected
                          },
                          ...(selectedChains === undefined
                            ? {}
                            : {
                                networkChainSelections: {
                                  ...account.networkChainSelections,
                                  [network]: selectedChains
                                }
                              }),
                          ...(birthdayHeight === undefined
                            ? {}
                            : {
                                networkBirthdayHeights: {
                                  ...account.networkBirthdayHeights,
                                  [network]: birthdayHeight
                                },
                                ...(snapshot.state.currentNetwork === network
                                  ? { birthdayHeight }
                                  : {})
                              })
                        }
                      : account
                  )
                }
              : item
          )
        }
      }
    })
  })
}

export function renameRetainedWalletMetadata(
  walletId: string,
  expectedName: string,
  displayName: string
): Promise<void> {
  return withMetadataLock(async () => {
    const saved = await chrome.storage.local.get([WALLET_STATE_KEY, DELETED_WALLETS_KEY])
    const snapshot = parseSnapshot(saved[WALLET_STATE_KEY])
    const deleted = parseDeletedIds(saved[DELETED_WALLETS_KEY])
    const wallet = snapshot?.state.wallets.find(item => item.id === walletId)
    if (!snapshot || deleted.has(walletId) || !wallet || wallet.name !== expectedName) {
      throw new Error('Wallet changed or was removed. Please try again.')
    }
    await chrome.storage.local.set({
      [WALLET_STATE_KEY]: {
        ...snapshot,
        state: {
          ...snapshot.state,
          wallets: snapshot.state.wallets.map(item =>
            item.id === walletId ? { ...item, name: displayName } : item
          )
        }
      }
    })
  })
}

export function renameRetainedAccountMetadata(
  walletId: string,
  accountId: string,
  expectedDisplayName: string | null,
  displayName: string
): Promise<void> {
  return withMetadataLock(async () => {
    const saved = await chrome.storage.local.get([
      WALLET_STATE_KEY,
      DELETED_WALLETS_KEY,
      DELETED_ACCOUNTS_KEY
    ])
    const snapshot = parseSnapshot(saved[WALLET_STATE_KEY])
    const deletedWallets = parseDeletedIds(saved[DELETED_WALLETS_KEY])
    const deletedAccounts = parseDeletedIds(saved[DELETED_ACCOUNTS_KEY])
    const wallet = snapshot?.state.wallets.find(item => item.id === walletId)
    const accountKey = `${walletId}_${accountId}`
    if (
      !snapshot ||
      deletedWallets.has(walletId) ||
      deletedAccounts.has(`mainnet_${accountKey}`) ||
      deletedAccounts.has(`testnet_${accountKey}`) ||
      !wallet?.accounts.some(account => account.id === accountId) ||
      (snapshot.state.accountDisplayNames?.[accountKey] ?? null) !== expectedDisplayName
    ) {
      throw new Error('Account changed or was removed. Please try again.')
    }
    await chrome.storage.local.set({
      [WALLET_STATE_KEY]: {
        ...snapshot,
        state: {
          ...snapshot.state,
          accountDisplayNames: {
            ...snapshot.state.accountDisplayNames,
            [accountKey]: displayName
          }
        }
      }
    })
  })
}

export function markWalletBackupVerified(
  walletId: string,
  createdAt: number,
  seedPhraseKey: string,
  verifiedAt: number,
  isCurrent: () => boolean
): Promise<void> {
  return withMetadataLock(async () => {
    if (!isCurrent()) throw new Error('Wallet changed or locked. Please try again.')
    const saved = await chrome.storage.local.get([WALLET_STATE_KEY, DELETED_WALLETS_KEY])
    const snapshot = parseSnapshot(saved[WALLET_STATE_KEY])
    const deleted = parseDeletedIds(saved[DELETED_WALLETS_KEY])
    const wallet = snapshot?.state.wallets.find(item => item.id === walletId)
    if (
      !isCurrent() ||
      !snapshot ||
      deleted.has(walletId) ||
      !wallet ||
      wallet.createdAt !== createdAt ||
      wallet.seedPhraseKey !== seedPhraseKey
    ) {
      throw new Error('Wallet changed or was removed. Please try again.')
    }
    await chrome.storage.local.set({
      [WALLET_STATE_KEY]: {
        ...snapshot,
        state: {
          ...snapshot.state,
          wallets: snapshot.state.wallets.map(item =>
            item.id === walletId
              ? {
                  ...item,
                  secretPhraseBackupVerifiedAt: Math.max(
                    item.secretPhraseBackupVerifiedAt ?? 0,
                    verifiedAt
                  )
                }
              : item
          )
        }
      }
    })
  })
}

export function matchesRemovalScope(
  accounts: readonly { id: string }[],
  accountIds: readonly string[]
): boolean {
  const ids = new Set(accounts.map(account => account.id))
  return (
    ids.size > 0 &&
    ids.size === accounts.length &&
    ids.size === accountIds.length &&
    new Set(accountIds).size === ids.size &&
    accountIds.every(id => ids.has(id))
  )
}

export function coversRemovalScope(
  accounts: readonly { id: string }[],
  accountIds: readonly string[]
): boolean {
  const ids = new Set(accounts.map(account => account.id))
  const requested = new Set(accountIds)
  return (
    ids.size > 0 &&
    ids.size === accounts.length &&
    requested.size === accountIds.length &&
    accountIds.length > 0 &&
    accounts.every(account => requested.has(account.id))
  )
}

function validAccountList(wallet: WalletItem): boolean {
  return (
    !wallet.needsReconnect &&
    wallet.accounts.length > 0 &&
    wallet.accounts.every(
      account =>
        account &&
        typeof account.id === 'string' &&
        account.id.length > 0 &&
        Number.isSafeInteger(account.derivationIndex) &&
        account.derivationIndex >= 0
    ) &&
    new Set(wallet.accounts.map(account => account.id)).size === wallet.accounts.length &&
    new Set(wallet.accounts.map(account => account.derivationIndex)).size === wallet.accounts.length
  )
}

export function commitWalletMetadataDeletion(
  walletId: string,
  accountIds: readonly string[],
  credentialGenerationId: string,
  native = false
): Promise<void> {
  return withMetadataLock(async () => {
    const saved = await chrome.storage.local.get([
      WALLET_STATE_KEY,
      DELETED_WALLETS_KEY,
      DELETED_WALLET_RECORDS_KEY
    ])
    const snapshot = parseSnapshot(saved[WALLET_STATE_KEY]) ?? {
      version: 0,
      state: { wallets: [], currentWalletId: null, currentAccountId: null }
    }
    const deleted = parseDeletedIds(saved[DELETED_WALLETS_KEY])
    const records = parseDeletionRecords(saved[DELETED_WALLET_RECORDS_KEY])
    const matches = snapshot.state.wallets.filter(item => item.id === walletId)
    if (
      deleted.has(walletId) ||
      records[walletId] ||
      (native
        ? matches.length !== 0 || !accountIds.length
        : matches.length !== 1 ||
          !validAccountList(matches[0]) ||
          !coversRemovalScope(matches[0].accounts, accountIds))
    ) {
      throw new Error('Wallet changed. Please review the removal again.')
    }
    records[walletId] = { accountIds: [...accountIds], credentialGenerationId }
    deleted.add(walletId)
    await chrome.storage.local.set({
      [DELETED_WALLETS_KEY]: [...deleted],
      [DELETED_WALLET_RECORDS_KEY]: records,
      ...(!native && { [WALLET_STATE_KEY]: filterDeleted(snapshot, new Set([walletId])) })
    })
  })
}

export function commitAccountMetadataDeletion(
  walletId: string,
  accountId: string,
  network: 'mainnet' | 'testnet',
  derivationIndex: number,
  credentialGenerationId?: string
): Promise<void> {
  if (!Number.isSafeInteger(derivationIndex) || derivationIndex < 0) {
    return Promise.reject(new Error('Invalid account derivation index'))
  }
  return withMetadataLock(async () => {
    const saved = await chrome.storage.local.get([
      WALLET_STATE_KEY,
      DELETED_WALLETS_KEY,
      DELETED_ACCOUNTS_KEY,
      DELETED_ACCOUNT_INDEXES_KEY,
      PENDING_ACCOUNT_CLEANUP_KEY
    ])
    const snapshot = parseSnapshot(saved[WALLET_STATE_KEY])
    if (!snapshot) throw new Error('Wallet metadata is unavailable')
    const deletedAccounts = parseDeletedIds(saved[DELETED_ACCOUNTS_KEY])
    const accountKey = `${network}_${walletId}_${accountId}`
    const matches = snapshot.state.wallets.filter(item => item.id === walletId)
    const wallet = matches[0]
    const isDeleted = (id: string) =>
      deletedAccounts.has(`mainnet_${walletId}_${id}`) ||
      deletedAccounts.has(`testnet_${walletId}_${id}`)
    if (
      matches.length !== 1 ||
      !validAccountList(wallet) ||
      parseDeletedIds(saved[DELETED_WALLETS_KEY]).has(walletId) ||
      isDeleted(accountId) ||
      !wallet.accounts.some(
        item => item.id === accountId && item.derivationIndex === derivationIndex
      )
    ) {
      throw new Error('Wallet account changed. Please review the removal again.')
    }
    if (!wallet.accounts.some(item => item.id !== accountId && !isDeleted(item.id))) {
      throw new Error('Cannot remove the last account. Confirm wallet removal instead.')
    }
    deletedAccounts.add(accountKey)
    const storedIndexes = saved[DELETED_ACCOUNT_INDEXES_KEY]
    if (
      storedIndexes != null &&
      (typeof storedIndexes !== 'object' || Array.isArray(storedIndexes))
    ) {
      throw new Error('Deleted account indexes are unavailable')
    }
    const indexes = { ...(storedIndexes as Record<string, number> | undefined) }
    indexes[accountKey] = derivationIndex
    const pending = parsePendingAccounts(saved[PENDING_ACCOUNT_CLEANUP_KEY])
    pending[accountKey] = credentialGenerationId
      ? { derivationIndex, credentialGenerationId }
      : derivationIndex
    await chrome.storage.local.set({
      [DELETED_ACCOUNTS_KEY]: [...deletedAccounts],
      [DELETED_ACCOUNT_INDEXES_KEY]: indexes,
      [PENDING_ACCOUNT_CLEANUP_KEY]: pending,
      [WALLET_STATE_KEY]: filterDeleted(snapshot, new Set(), new Set([accountKey]))
    })
  })
}

export function getDeletedAccountIndexes(walletId: string): Promise<number[]> {
  return withMetadataLock(async () => {
    const saved = await chrome.storage.local.get(DELETED_ACCOUNT_INDEXES_KEY)
    const value = saved[DELETED_ACCOUNT_INDEXES_KEY]
    if (value == null) return []
    if (typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Deleted account indexes are unavailable')
    }
    const indexes = Object.entries(value as Record<string, unknown>)
      .filter(
        ([key]) => key.startsWith(`mainnet_${walletId}_`) || key.startsWith(`testnet_${walletId}_`)
      )
      .map(([, index]) => index)
    if (indexes.some(index => !Number.isSafeInteger(index) || (index as number) < 0)) {
      throw new Error('Deleted account indexes are unavailable')
    }
    return indexes as number[]
  })
}

export function getAccountDeletionRecord(
  walletId: string,
  accountId: string,
  network: 'mainnet' | 'testnet'
): Promise<{ derivationIndex: number; credentialGenerationId?: string } | null> {
  return withMetadataLock(async () => {
    const saved = await chrome.storage.local.get([
      PENDING_ACCOUNT_CLEANUP_KEY,
      DELETED_WALLETS_KEY,
      DELETED_ACCOUNTS_KEY,
      DELETED_ACCOUNT_INDEXES_KEY,
      WALLET_STATE_KEY
    ])
    const key = `${network}_${walletId}_${accountId}`
    const record = parsePendingAccounts(saved[PENDING_ACCOUNT_CLEANUP_KEY])[key]
    const index = typeof record === 'number' ? record : record?.derivationIndex
    const matches = parseSnapshot(saved[WALLET_STATE_KEY])?.state.wallets.filter(
      item => item.id === walletId
    )
    const wallet = matches?.[0]
    if (
      index === undefined ||
      !wallet ||
      matches?.length !== 1 ||
      !validAccountList(wallet) ||
      parseDeletedIds(saved[DELETED_WALLETS_KEY]).has(walletId) ||
      !parseDeletedIds(saved[DELETED_ACCOUNTS_KEY]).has(key) ||
      saved[DELETED_ACCOUNT_INDEXES_KEY]?.[key] !== index ||
      wallet.accounts.some(account => account.id === accountId || account.derivationIndex === index)
    )
      return null
    return typeof record === 'number' ? { derivationIndex: index } : record
  })
}

export function getPendingAccountCleanups(): Promise<
  { walletId: string; accountId: string; network: 'mainnet' | 'testnet'; derivationIndex: number }[]
> {
  return withMetadataLock(async () => {
    const saved = await chrome.storage.local.get(PENDING_ACCOUNT_CLEANUP_KEY)
    return Object.entries(parsePendingAccounts(saved[PENDING_ACCOUNT_CLEANUP_KEY])).map(
      ([key, record]) => {
        const [network, walletId, ...accountId] = key.split('_')
        return {
          network: network as 'mainnet' | 'testnet',
          walletId,
          accountId: accountId.join('_'),
          derivationIndex: typeof record === 'number' ? record : record.derivationIndex
        }
      }
    )
  })
}

export function getLegacyPendingCleanupIds() {
  return withMetadataLock(async () => {
    const saved = await chrome.storage.local.get(LEGACY_PENDING_CLEANUP_KEY)
    return parseDeletedIds(saved[LEGACY_PENDING_CLEANUP_KEY])
  })
}

export function getLegacyCleanupAction(walletId: string): Promise<'complete' | 'unblock' | null> {
  return withMetadataLock(async () => {
    const saved = await chrome.storage.local.get([
      LEGACY_PENDING_CLEANUP_KEY,
      DELETED_WALLETS_KEY,
      DELETED_ACCOUNTS_KEY,
      WALLET_STATE_KEY
    ])
    if (!parseDeletedIds(saved[LEGACY_PENDING_CLEANUP_KEY]).has(walletId)) return null
    const snapshot = parseSnapshot(saved[WALLET_STATE_KEY])
    if (!snapshot) return null
    const matches = snapshot.state.wallets.filter(item => item.id === walletId)
    const deleted = parseDeletedIds(saved[DELETED_WALLETS_KEY]).has(walletId)
    if (!matches.length) return deleted ? 'complete' : null
    if (deleted || matches.length !== 1 || !validAccountList(matches[0])) return null
    const deletedAccounts = parseDeletedIds(saved[DELETED_ACCOUNTS_KEY])
    const conflict = matches[0].accounts.some(
      account =>
        deletedAccounts.has(`mainnet_${walletId}_${account.id}`) ||
        deletedAccounts.has(`testnet_${walletId}_${account.id}`)
    )
    return conflict ? null : 'unblock'
  })
}

export function completeLegacyPendingCleanup(walletId: string): Promise<void> {
  return withMetadataLock(async () => {
    const saved = await chrome.storage.local.get(LEGACY_PENDING_CLEANUP_KEY)
    const pending = parseDeletedIds(saved[LEGACY_PENDING_CLEANUP_KEY])
    pending.delete(walletId)
    await chrome.storage.local.set({ [LEGACY_PENDING_CLEANUP_KEY]: [...pending] })
  })
}

export function completeAccountMetadataDeletion(
  walletId: string,
  accountId: string,
  network: 'mainnet' | 'testnet'
): Promise<void> {
  return withMetadataLock(async () => {
    const saved = await chrome.storage.local.get(PENDING_ACCOUNT_CLEANUP_KEY)
    const pending = parsePendingAccounts(saved[PENDING_ACCOUNT_CLEANUP_KEY])
    delete pending[`${network}_${walletId}_${accountId}`]
    await chrome.storage.local.set({ [PENDING_ACCOUNT_CLEANUP_KEY]: pending })
  })
}

export function getPendingWalletCleanups(): Promise<string[]> {
  return withMetadataLock(async () => {
    const saved = await chrome.storage.local.get(DELETED_WALLET_RECORDS_KEY)
    return Object.keys(parseDeletionRecords(saved[DELETED_WALLET_RECORDS_KEY]))
  })
}

export function getWalletDeletionRecord(
  walletId: string
): Promise<{ accountIds: string[]; credentialGenerationId?: string } | null> {
  return withMetadataLock(async () => {
    const saved = await chrome.storage.local.get([
      DELETED_WALLETS_KEY,
      DELETED_WALLET_RECORDS_KEY,
      WALLET_STATE_KEY
    ])
    if (parseSnapshot(saved[WALLET_STATE_KEY])?.state.wallets.some(item => item.id === walletId))
      return null
    if (!parseDeletedIds(saved[DELETED_WALLETS_KEY]).has(walletId)) return null
    const record = parseDeletionRecords(saved[DELETED_WALLET_RECORDS_KEY])[walletId]
    return Array.isArray(record) ? { accountIds: record } : (record ?? null)
  })
}

export function completeWalletMetadataDeletion(walletId: string): Promise<void> {
  return withMetadataLock(async () => {
    const saved = await chrome.storage.local.get([
      DELETED_WALLET_RECORDS_KEY,
      PENDING_ACCOUNT_CLEANUP_KEY
    ])
    const records = parseDeletionRecords(saved[DELETED_WALLET_RECORDS_KEY])
    const pending = parsePendingAccounts(saved[PENDING_ACCOUNT_CLEANUP_KEY])
    delete records[walletId]
    for (const key of Object.keys(pending)) {
      if (key.startsWith(`mainnet_${walletId}_`) || key.startsWith(`testnet_${walletId}_`)) {
        delete pending[key]
      }
    }
    await chrome.storage.local.set({
      [DELETED_WALLET_RECORDS_KEY]: records,
      [PENDING_ACCOUNT_CLEANUP_KEY]: pending
    })
  })
}

export function reconcileReimportedWallets(
  resolveVerifiedWallets: (
    completed: ReadonlySet<string>,
    pending: ReadonlyMap<string, { credentialGenerationId: string; wallet?: WalletItem }>
  ) => Promise<readonly string[]>
): Promise<void> {
  return withMetadataLock(async () => {
    const saved = await chrome.storage.local.get([
      DELETED_WALLETS_KEY,
      DELETED_WALLET_RECORDS_KEY,
      PENDING_ACCOUNT_CLEANUP_KEY,
      LEGACY_PENDING_CLEANUP_KEY,
      WALLET_STATE_KEY
    ])
    const deleted = parseDeletedIds(saved[DELETED_WALLETS_KEY])
    if (deleted.size === 0) return
    const pendingWallets = parseDeletionRecords(saved[DELETED_WALLET_RECORDS_KEY])
    const pendingAccounts = Object.keys(parsePendingAccounts(saved[PENDING_ACCOUNT_CLEANUP_KEY]))
    const legacyPending = parseDeletedIds(saved[LEGACY_PENDING_CLEANUP_KEY])
    const completed = new Set<string>()
    const pending = new Map<string, { credentialGenerationId: string; wallet?: WalletItem }>()
    const wallets = parseSnapshot(saved[WALLET_STATE_KEY])?.state.wallets ?? []
    for (const id of deleted) {
      if (
        legacyPending.has(id) ||
        pendingAccounts.some(
          key => key.startsWith(`mainnet_${id}_`) || key.startsWith(`testnet_${id}_`)
        )
      )
        continue
      const record = pendingWallets[id]
      if (!record) completed.add(id)
      else if (!Array.isArray(record)) {
        const matches = wallets.filter(item => item.id === id)
        if (matches.length > 1 || (matches[0] && !validAccountList(matches[0]))) continue
        pending.set(id, {
          credentialGenerationId: record.credentialGenerationId,
          wallet: matches[0]
        })
      }
    }
    if (!completed.size && !pending.size) return
    const verified = await resolveVerifiedWallets(completed, pending)
    const previousCount = deleted.size
    for (const walletId of verified) {
      if (pending.has(walletId)) delete pendingWallets[walletId]
      if (completed.has(walletId) || pending.has(walletId)) deleted.delete(walletId)
    }
    if (deleted.size !== previousCount) {
      await chrome.storage.local.set({
        [DELETED_WALLETS_KEY]: [...deleted],
        [DELETED_WALLET_RECORDS_KEY]: pendingWallets
      })
    }
  })
}

export function resetWalletMetadata(): Promise<void> {
  return withMetadataLock(async () => {
    const saved = await chrome.storage.local.get([WALLET_STATE_KEY, DELETED_WALLETS_KEY])
    const snapshot = parseSnapshot(saved[WALLET_STATE_KEY])
    const deleted = parseDeletedIds(saved[DELETED_WALLETS_KEY])
    for (const wallet of snapshot?.state.wallets ?? []) deleted.add(wallet.id)
    await chrome.storage.local.set({
      [DELETED_WALLETS_KEY]: [...deleted],
      [WALLET_STATE_KEY]: {
        version: snapshot?.version ?? 0,
        state: {
          ...snapshot?.state,
          wallets: [],
          currentWalletId: null,
          currentAccountId: null,
          accountDisplayNames: {},
          zecPrice: 0
        }
      }
    })
  })
}

export async function refreshWalletMetadata(
  hydrate: () => Promise<void> | void,
  isHydrated: () => boolean
): Promise<void> {
  if (!navigator.locks) throw new Error('Wallet storage coordination is unavailable')
  await navigator.locks.request(HYDRATION_LOCK, async () => {
    await hydrate()
    if (!isHydrated()) throw new Error('Wallet metadata could not be loaded')
  })
}
