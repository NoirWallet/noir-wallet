import type { KeyringCommandBinding } from '@/core/keyring/ports'
import { birthdayBackupAccounts } from '@/core/wallet/account-network-selection'
import { buildAccountKey } from '@/core/wallet/account-scope'
import {
  collectBirthdayWalletSpends,
  hasExternalBirthdayReceipt,
  isValidZcashBirthdayHeight
} from '@/core/wallet/birthday-height'
import { forwardKeyringRpcToOffscreen } from '@/infrastructure/worker/client'
import type { BirthdayIdentity, WasmTransactionEntry } from '@/core/worker/types'
import { lightwalletd } from '@/infrastructure/chains/zcash/lightwalletd-client'
import { loadTransactions } from '@/lib/indexed-db'
import {
  DEFAULT_NETWORK as network,
  getNetworkConfig
} from '@/infrastructure/chains/runtime-network'
import { withUndeletedWalletAccountMetadata } from '@/lib/wallet-metadata-storage'
import { useAccountDataStore } from '@/store/account-data-store'
import { useWalletStore, waitForHydration } from '@/store/wallet-store'
import type { AccountData, Network } from '@/types'
import {
  syncBirthdayRegistry,
  type BirthdayProof,
  type BirthdayReader,
  type BirthdayRecord,
  type BirthdaySigner
} from './api'
import type {
  BirthdayMessage,
  ZcashBirthdayBackupAccount,
  ZcashBirthdayBackupPreference
} from './client'

type BackupState = ZcashBirthdayBackupPreference & { confirmedHeight?: number }
const active = new Map<string, AbortController>()

interface Credentials {
  getCredentialBinding(
    walletId: string
  ): Promise<Extract<KeyringCommandBinding, { kind: 'credential' }>>
}

function backupAccounts(walletId: string) {
  const state = useWalletStore.getState()
  return state.currentNetwork === network
    ? birthdayBackupAccounts(state.getWallet(walletId), network)
    : []
}

function birthdayReader(identity: BirthdayIdentity): BirthdayReader {
  return {
    query: timestamp =>
      forwardKeyringRpcToOffscreen<BirthdayProof>('credential.birthdayQuery', {
        ...identity,
        timestamp
      }),
    open: record =>
      forwardKeyringRpcToOffscreen<number>('credential.birthdayOpen', { ...identity, record })
  }
}

async function accountSigner(
  credentials: Credentials,
  walletId: string,
  accountIndex: number
): Promise<BirthdaySigner> {
  const { globalUnlockEpoch, credentialGenerationId } =
    await credentials.getCredentialBinding(walletId)
  const identity = { network, walletId, accountIndex, globalUnlockEpoch, credentialGenerationId }
  return {
    ...birthdayReader(identity),
    register: (height, timestamp) =>
      forwardKeyringRpcToOffscreen<BirthdayRecord>('credential.birthdayRegister', {
        ...identity,
        height,
        timestamp
      })
  }
}

export async function handleBirthdayMessage(message: BirthdayMessage, credentials: Credentials) {
  if (message.type === 'RECOVER_ZCASH_BIRTHDAY') {
    return recoverBirthday(birthdayReader({ network, accountIndex: 0, mnemonic: message.mnemonic }))
  }
  if (message.type === 'RECOVER_ZCASH_ACCOUNT_BIRTHDAY') {
    const signer = await accountSigner(credentials, message.walletId, message.derivationIndex)
    return recoverBirthday(signer)
  }
  await waitForHydration()
  if (!backupAccounts(message.walletId).some(account => account.id === message.accountId)) {
    throw new Error('Birthday Backup unavailable')
  }
  const update =
    message.type === 'SET_ZCASH_BIRTHDAY_BACKUP'
      ? message.enabled
      : message.type === 'ACK_ZCASH_BIRTHDAY_BACKUP'
        ? 'acknowledge'
        : 'read'
  return birthdayBackupPreference(message, update)
}

function storageKey(network: Network, walletId: string, accountId: string) {
  return `zcash_birthday_backup:${JSON.stringify([network, walletId, accountId])}`
}

export async function clearBirthdayBackup(walletId: string, accountId: string) {
  const keys = [
    storageKey('mainnet', walletId, accountId),
    storageKey('testnet', walletId, accountId)
  ]
  for (const key of keys) active.get(key)?.abort()
  await chrome.storage.local.remove(keys)
}

function parseState(saved: unknown): BackupState {
  if (saved === undefined) return { enabled: true, notified: false }
  if (
    !saved ||
    typeof saved !== 'object' ||
    !('enabled' in saved) ||
    typeof saved.enabled !== 'boolean'
  ) {
    throw new Error('Invalid Birthday Backup preference')
  }
  return {
    enabled: saved.enabled,
    notified: 'notified' in saved && saved.notified === true,
    ...('confirmedHeight' in saved && isValidZcashBirthdayHeight(saved.confirmedHeight)
      ? { confirmedHeight: saved.confirmedHeight }
      : {})
  }
}

function birthdayBackupPreference(
  { walletId, accountId }: ZcashBirthdayBackupAccount,
  update: 'read' | 'acknowledge' | boolean
): Promise<ZcashBirthdayBackupPreference> {
  const key = storageKey(network, walletId, accountId)
  return withUndeletedWalletAccountMetadata(walletId, accountId, network, async () => {
    const state = parseState((await chrome.storage.local.get(key))[key])
    if (update === 'read' || (update === 'acknowledge' && state.notified)) {
      return { enabled: state.enabled, notified: state.notified }
    }
    const enabled = update === 'acknowledge' ? state.enabled : update
    if (!enabled) active.get(key)?.abort()
    await chrome.storage.local.set({ [key]: { ...state, enabled, notified: true } })
    return { enabled, notified: true }
  })
}

async function recoverBirthday(reader: BirthdayReader) {
  const signal = AbortSignal.timeout(9_000)
  const config = getNetworkConfig(network)
  const tip = await lightwalletd(config, { signal }).getLatestBlockHeight(30_000)
  const height = await syncBirthdayRegistry({
    network,
    tip,
    signal,
    query: reader.query,
    open: reader.open
  })
  if (height === null) return { height, timestamp: null }
  const timestamp = await lightwalletd(config, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(1_500)])
  })
    .getBlockTime(height)
    .catch(() => null)
  return { height, timestamp }
}

interface SyncedWallet {
  walletId: string
  credentials: Credentials
  historyFor: (accountId: string) => readonly WasmTransactionEntry[] | undefined
  isCurrent: () => boolean
}

function needsBackup(state: BackupState, height: number) {
  return state.enabled && state.notified && height < (state.confirmedHeight ?? Infinity)
}

export async function backupSyncedBirthdays(wallet: SyncedWallet) {
  const { walletId, credentials, historyFor } = wallet
  const accounts = backupAccounts(walletId)
  if (!accounts.length) return
  const syncState = () => useAccountDataStore.getState().getWalletSyncState(network, walletId)
  const scanned = syncState().currentHeight
  const isAccountCurrent = (account: AccountData) => {
    const sync = syncState()
    if (
      !wallet.isCurrent() ||
      sync.isSyncing ||
      sync.syncProgress !== 100 ||
      sync.currentHeight !== scanned
    )
      return false
    const selected = backupAccounts(walletId).find(candidate => candidate.id === account.id)
    return (
      selected?.derivationIndex === account.derivationIndex &&
      selected.birthdayHeight === account.birthdayHeight
    )
  }
  const histories = new Map<string, readonly WasmTransactionEntry[]>()
  for (const account of useWalletStore.getState().getWallet(walletId)?.accounts ?? []) {
    const entries = historyFor(account.id)
    if (entries) histories.set(account.id, entries)
  }
  if (accounts.some(account => !histories.has(account.id))) return
  const candidates = accounts.flatMap(account => {
    const entries = histories.get(account.id)
    const key = storageKey(network, walletId, account.id)
    if (
      active.has(key) ||
      !isValidZcashBirthdayHeight(account.birthdayHeight) ||
      !entries?.some(entry => entry.status === 'mined')
    )
      return []
    return [{ account, entries, key }]
  })
  if (!candidates.length) return
  const saved = await chrome.storage.local.get(candidates.map(({ key }) => key))
  const pending = candidates.filter(
    ({ account, key }) =>
      needsBackup(parseState(saved[key]), account.birthdayHeight) && isAccountCurrent(account)
  )
  if (!pending.length) return
  const local = new Map(
    await Promise.all(
      accounts.map(
        async account =>
          [
            account.id,
            await loadTransactions(buildAccountKey(network, walletId, account.id))
          ] as const
      )
    )
  )
  const spends = collectBirthdayWalletSpends(histories.values(), local.values())
  for (const { account, entries, key } of pending) {
    const { id, birthdayHeight: height, derivationIndex } = account
    if (
      active.has(key) ||
      !hasExternalBirthdayReceipt(height, scanned, entries, local.get(id) ?? [], spends)
    )
      continue
    const controller = new AbortController()
    active.set(key, controller)
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)])
    const isCurrent = () => !signal.aborted && isAccountCurrent(account)
    try {
      const state = parseState((await chrome.storage.local.get(key))[key])
      if (!needsBackup(state, height) || !isCurrent()) continue
      const signer = await accountSigner(credentials, walletId, derivationIndex)
      const confirmedHeight = await syncBirthdayRegistry({
        network,
        height,
        tip: scanned,
        signal,
        isCurrent,
        ...signer
      })
      if (confirmedHeight === null) continue
      await withUndeletedWalletAccountMetadata(walletId, id, network, async () => {
        if (isCurrent()) await chrome.storage.local.set({ [key]: { ...state, confirmedHeight } })
      })
    } catch {
      continue
    } finally {
      active.delete(key)
    }
  }
}
