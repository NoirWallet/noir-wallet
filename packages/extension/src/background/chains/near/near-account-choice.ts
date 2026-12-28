import {
  clearNearAddAccountChoice,
  readNearAddAccountChoice,
  stageNearAddAccountChoice
} from '@/infrastructure/chains/near/account-choice-session'
import { NEAR_NETWORKS } from '@/config/networks'
import { applyNearMnemonicImportPlan } from '@/core/chains/near/mnemonic-import'
import {
  executeNearAccountChoiceCommit,
  mergeNearAddAccountChoice,
  planNearAccountChoiceCommit,
  type NearAccountChoiceSelection,
  type NearAddAccountEntry,
  type NearEnableEntry
} from '@/core/chains/near/near-choice-entry'
import type { AccountNetworkFamily } from '@/core/wallet/account-network-selection'
import { createConfiguredNearRpcClient } from '@/infrastructure/chains/near/near-configured-rpc-client'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { setAccountNetworkSelection } from '@/lib/wallet-metadata-storage'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import type { AccountData } from '@/types'

import {
  deleteUnplannedKeys,
  discoverImportedNearAccountPage,
  discoverNearAccountsForPublicKeys,
  type NearImportAccountDiscovery
} from './near-import-account-page'
import { openNearChainForExistingWallet } from './near-account-messages'
import { deriveNearChoiceKeys, withNearImportTools } from './near-mnemonic-import'

export interface NearAccountChoiceRuntime {
  readWordCount(walletId: string): Promise<12 | 24 | null>
  createAccount(input: {
    readonly walletId: string
    readonly derivationIndex: number
    readonly birthdayHeight?: number
    readonly accountName?: string
    readonly selectedNetworkFamilies?: readonly AccountNetworkFamily[]
  }): Promise<{ readonly accountId: string; readonly derivationIndex: number }>
  writeChainAccount(input: {
    readonly walletId: string
    readonly accountId: string
    readonly identity: string
    readonly implicitAddress: string
  }): Promise<void>
  startOnChainAccount(input: {
    readonly walletId: string
    readonly accountId: string
    readonly kind: 'implicit' | 'named'
    readonly nearAccountId: string
  }): Promise<boolean>
  sync(): Promise<void>
}

export async function handleNearAccountChoiceMessage(
  message: Readonly<Record<string, unknown>>,
  runtime: NearAccountChoiceRuntime
): Promise<
  | NearImportAccountDiscovery
  | { readonly status: 'committed' | 'unavailable'; readonly accountId?: string }
> {
  const parsed = parseNearAccountChoiceMessage(message)
  if (!parsed || !isSoftwareMnemonicWallet(parsed.entry.walletId)) return { status: 'unavailable' }
  try {
    const wordCount = await runtime.readWordCount(parsed.entry.walletId)
    if (wordCount === null) return { status: 'unavailable' }
    const discovered = await discoverChoice(parsed.entry, wordCount)
    if (parsed.type === 'discover') {
      return discovered.status === 'ready' ? { ...discovered, wordCount } : discovered
    }
    if (discovered.status !== 'ready') return { status: 'unavailable' }
    const entry = await resolveCommitEntry(parsed.entry)
    if (!entry) return { status: 'unavailable' }
    const account =
      entry.kind === 'enable'
        ? useWalletStore.getState().getAccount(entry.walletId, entry.accountId)
        : useWalletStore
            .getState()
            .getWallet(entry.walletId)
            ?.accounts.find(item => item.derivationIndex === entry.derivationIndex)
    if (entry.kind === 'enable' && !account) return { status: 'unavailable' }
    const facts = choiceFacts(discovered, parsed.selection, parsed.nearAccountId)
    if (!facts) return { status: 'unavailable' }
    const ed25519FullAccess =
      facts.selection === 'named' || facts.selection === 'bound-implicit'
        ? facts.mlDsaFullAccess
          ? await readEd25519FullAccess(
              entry.walletId,
              entry.kind === 'enable' ? entry.accountId : entry.derivationIndex,
              facts.nearAccountId,
              wordCount
            )
          : false
        : discovered.implicitEd25519FullAccess === true
    const network = DEFAULT_NETWORK === 'mainnet' ? 'mainnet' : 'testnet'
    const plan = planNearAccountChoiceCommit({
      entry,
      accountIndex:
        entry.kind === 'enable' ? (account?.derivationIndex ?? -1) : entry.derivationIndex,
      network,
      wordCount,
      selection: facts.selection,
      nearAccountId: facts.nearAccountId,
      mlDsaFullAccess: facts.mlDsaFullAccess,
      implicitAddress: discovered.implicitAddress,
      implicitExists: discovered.implicitExists,
      ed25519FullAccess,
      blocked: facts.blocked,
      currentFamilies: entry.kind === 'enable' ? storedFamilies(account, network) : undefined,
      currentChainIds: entry.kind === 'enable' ? storedChainIds(account, network) : undefined,
      nearChainId: NEAR_NETWORKS[network].chainId,
      existingAccountId: entry.kind === 'add-account' ? (account?.id ?? null) : null
    })
    if (!plan) return { status: 'unavailable' }
    return executeNearAccountChoiceCommit(
      { entry, plan },
      {
        createAccount: runtime.createAccount,
        async rememberCreatedAccount(next) {
          await stageNearAddAccountChoice(next)
        },
        async saveNearIdentity(save) {
          await withNearImportTools(save.walletId, save.accountId, async tools => {
            if (tools.accountIndex !== save.accountIndex) {
              throw new Error('NEAR import account is missing')
            }
            await applyNearMnemonicImportPlan(
              save.plan,
              tools.effect,
              save.selectedAccountId,
              tools.accountIndex
            )
            await deleteUnplannedKeys(tools, save.walletId, save.accountId, save.plan)
          })
        },
        writeChainAccount: runtime.writeChainAccount,
        async openChain(open) {
          const opened = await openNearChainForExistingWallet({
            walletId: open.walletId,
            accountIndex: open.accountIndex,
            kind: open.kind,
            nearAccountId: open.nearAccountId,
            wordCount
          })
          return opened.status === 'created'
        },
        startOnChainAccount: runtime.startOnChainAccount,
        async setSelection(selection) {
          await setAccountNetworkSelection(
            selection.walletId,
            selection.accountId,
            network,
            selection.families,
            undefined,
            selection.chainIds
          )
          await rehydrateWalletStore()
        },
        sync: () => runtime.sync(),
        clearAddAccountChoice: clearNearAddAccountChoice
      }
    )
  } catch {
    return { status: 'unavailable' }
  }
}

async function discoverChoice(
  entry: NearEnableEntry | NearAddAccountEntry,
  wordCount: 12 | 24
): Promise<NearImportAccountDiscovery> {
  if (entry.kind === 'enable') {
    return discoverImportedNearAccountPage({
      walletId: entry.walletId,
      accountId: entry.accountId,
      wordCount
    })
  }
  const network = DEFAULT_NETWORK === 'mainnet' ? 'mainnet' : 'testnet'
  const keys = await deriveNearChoiceKeys({
    walletId: entry.walletId,
    accountIndex: entry.derivationIndex,
    wordCount
  })
  return discoverNearAccountsForPublicKeys({
    network,
    ed25519: { publicKey: keys.publicKey, implicitAddress: keys.implicitAddress },
    mlDsaPublicKey: keys.mlDsaPublicKey,
    exclude: null
  })
}

async function resolveCommitEntry(
  entry: NearEnableEntry | NearAddAccountEntry
): Promise<NearEnableEntry | NearAddAccountEntry | null> {
  if (entry.kind === 'enable') return entry
  const stored = mergeNearAddAccountChoice(entry, await readNearAddAccountChoice())
  return stored
}

function choiceFacts(
  discovered: Extract<NearImportAccountDiscovery, { status: 'ready' }>,
  selection: NearAccountChoiceSelection,
  nearAccountId: string
): {
  readonly selection: NearAccountChoiceSelection
  readonly nearAccountId: string
  readonly mlDsaFullAccess: boolean
  readonly blocked: boolean
} | null {
  if (selection === 'implicit') {
    return {
      selection,
      nearAccountId: discovered.implicitAddress,
      mlDsaFullAccess: discovered.implicitMlDsaFullAccess === true,
      blocked: discovered.implicitAlreadyImported
    }
  }
  if (selection === 'create-named') {
    return { selection, nearAccountId, mlDsaFullAccess: false, blocked: false }
  }
  const accounts =
    selection === 'named' ? discovered.namedAccounts : discovered.boundImplicitAccounts
  const account = accounts.find(item => item.accountId === nearAccountId)
  if (!account || account.accountId === discovered.implicitAddress) return null
  return {
    selection,
    nearAccountId: account.accountId,
    mlDsaFullAccess: account.mlDsaFullAccess,
    blocked: account.alreadyImported
  }
}

async function readEd25519FullAccess(
  walletId: string,
  account: string | number,
  nearAccountId: string,
  wordCount: 12 | 24
): Promise<boolean> {
  const accountIndex = typeof account === 'number' ? account : derivationIndex(walletId, account)
  if (accountIndex === null) return false
  const keys = await deriveNearChoiceKeys({ walletId, accountIndex, wordCount })
  const network = DEFAULT_NETWORK === 'mainnet' ? 'mainnet' : 'testnet'
  const config = NEAR_NETWORKS[network]
  const rpc = createConfiguredNearRpcClient({ chainId: config.chainId, rpcUrl: config.rpcUrl })
  const snapshot = await rpc.getAccessKey(nearAccountId, keys.publicKey)
  return (
    snapshot !== null &&
    snapshot.accountId === nearAccountId &&
    snapshot.publicKey === keys.publicKey &&
    snapshot.permission.kind === 'full-access'
  )
}

function derivationIndex(walletId: string, accountId: string): number | null {
  const account = useWalletStore.getState().getAccount(walletId, accountId)
  return account && Number.isSafeInteger(account.derivationIndex) ? account.derivationIndex : null
}

function storedFamilies(
  account: AccountData | null | undefined,
  network: 'mainnet' | 'testnet'
): readonly AccountNetworkFamily[] | undefined {
  const families = account?.networkSelections?.[network]
  return families === undefined ? undefined : Object.freeze([...families])
}

function storedChainIds(
  account: AccountData | null | undefined,
  network: 'mainnet' | 'testnet'
): readonly string[] | undefined {
  const chainIds = account?.networkChainSelections?.[network]
  return chainIds === undefined ? undefined : Object.freeze([...chainIds])
}

function isSoftwareMnemonicWallet(walletId: string): boolean {
  const wallet = useWalletStore.getState().getWallet(walletId)
  return Boolean(wallet) && (wallet?.keySource === undefined || wallet?.keySource === 'software')
}

function parseNearAccountChoiceMessage(message: Readonly<Record<string, unknown>>):
  | { readonly type: 'discover'; readonly entry: NearEnableEntry | NearAddAccountEntry }
  | {
      readonly type: 'commit'
      readonly entry: NearEnableEntry | NearAddAccountEntry
      readonly selection: NearAccountChoiceSelection
      readonly nearAccountId: string
      readonly mlDsaFullAccess: boolean
    }
  | null {
  if (
    message.type !== 'NEAR_ACCOUNT_CHOICE_DISCOVER' &&
    message.type !== 'NEAR_ACCOUNT_CHOICE_COMMIT'
  ) {
    return null
  }
  const entry = parseChoiceEntry(message)
  if (!entry) return null
  if (message.type === 'NEAR_ACCOUNT_CHOICE_DISCOVER') return { type: 'discover', entry }
  if (
    (message.selection !== 'implicit' &&
      message.selection !== 'named' &&
      message.selection !== 'bound-implicit' &&
      message.selection !== 'create-named') ||
    typeof message.nearAccountId !== 'string' ||
    message.nearAccountId.length === 0 ||
    typeof message.mlDsaFullAccess !== 'boolean'
  ) {
    return null
  }
  return {
    type: 'commit',
    entry,
    selection: message.selection,
    nearAccountId: message.nearAccountId,
    mlDsaFullAccess: message.mlDsaFullAccess
  }
}

function parseChoiceEntry(
  message: Readonly<Record<string, unknown>>
): NearEnableEntry | NearAddAccountEntry | null {
  if (typeof message.walletId !== 'string' || message.walletId.length === 0) return null
  const hasAccount = Object.prototype.hasOwnProperty.call(message, 'accountId')
  const hasIndex = Object.prototype.hasOwnProperty.call(message, 'derivationIndex')
  if (message.source === 'enable') {
    if (
      !hasAccount ||
      hasIndex ||
      typeof message.accountId !== 'string' ||
      message.accountId.length === 0
    ) {
      return null
    }
    if (message.nearOnly !== undefined && message.nearOnly !== true) return null
    return {
      kind: 'enable',
      walletId: message.walletId,
      accountId: message.accountId,
      ...(message.nearOnly === true ? { nearOnly: true as const } : {})
    }
  }
  if (message.source === 'add-account') {
    if (
      message.nearOnly !== undefined ||
      hasAccount ||
      !hasIndex ||
      typeof message.derivationIndex !== 'number' ||
      !Number.isSafeInteger(message.derivationIndex) ||
      message.derivationIndex < 0 ||
      message.derivationIndex >= 2 ** 31
    ) {
      return null
    }
    return {
      kind: 'add-account',
      walletId: message.walletId,
      derivationIndex: message.derivationIndex
    }
  }
  return null
}
