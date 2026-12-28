import { validateMnemonic } from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english'
import {
  createExtensionNearIdentityPinStore,
  type NearIdentityPinRecord
} from '@/background/chains/near/near-identity-pin'
import { NEAR_NETWORKS } from '@/config/networks'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import {
  implicitAddressHeldByNearEd25519PrivateKey,
  indexImportedNearAccounts,
  liveNearAccountsFromSnapshot,
  listedNearAccountForWallet,
  nearAccountIdOwnedByWallet,
  preferredImportedNearAccount,
  type ImportedNearAccountIndex,
  type ImportedNearAccountOwner,
  type NearEd25519PrivateKeyHoldInput
} from '@/core/chains/near/imported-near-account'
import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'
import type { StorageV2Snapshot } from '@/core/storage/storage-v2-types'
import {
  NEAR_SHORT_ACCOUNT_INDEX,
  readNearDerivedPublicAccount
} from '@/core/chains/near/mnemonic-create'
import {
  applyNearMnemonicImportPlan,
  nearImportPreviewCandidate,
  parseNearYoctoBalance,
  planNearImportAccountCommit,
  type NearMnemonicImportPlan
} from '@/core/chains/near/mnemonic-import'
import {
  parseCredentialGenerationId,
  parseGlobalUnlockEpoch,
  parseSessionKeyDomainId,
  type KeyringCommandBinding
} from '@/core/keyring/ports'
import {
  discoverNearAccountCandidates,
  type NearNamedLookup
} from '@/infrastructure/chains/near/discovery'
import { createConfiguredNearRpcClient } from '@/infrastructure/chains/near/near-configured-rpc-client'
import type { NearReadRpc } from '@/infrastructure/chains/near/near-rpc-types'
import { BackgroundMultichainTransport } from '@/infrastructure/keyring/multichain/background-transport'
import { MultichainCommandClient } from '@/infrastructure/keyring/multichain/command-client'
import {
  parseRawEncryptedVault,
  parseRawNearMlDsaAccessKey
} from '@/core/keyring/protocol/raw-wallet-engine'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'

import type { MatchingSoftwareWallet } from '@/core/wallet/software-wallet-preview'
import { backgroundZcashWalletRuntime } from '@/background/chains/zcash/zcash-wallet-runtime'
import { withNearImportTools, type NearImportTools } from './near-mnemonic-import'

export interface NearImportNamedAccount {
  readonly accountId: string
  readonly balanceYocto: string | null
  readonly alreadyImported: boolean
  readonly mlDsaFullAccess: boolean
}

export type NearImportBoundImplicitAccount = NearImportNamedAccount

export type NearImportAccountDiscovery =
  | {
      readonly status: 'ready'
      readonly network: 'mainnet' | 'testnet'
      readonly implicitAddress: string
      readonly implicitExists: boolean
      readonly implicitBalanceYocto: string | null
      readonly implicitAlreadyImported: boolean
      readonly implicitMlDsaFullAccess: boolean | null
      readonly implicitEd25519FullAccess: boolean | null
      readonly truncated: boolean
      readonly namedLookup: NearNamedLookup
      readonly namedAccounts: readonly NearImportNamedAccount[]
      readonly boundImplicitAccounts: readonly NearImportBoundImplicitAccount[]
      readonly existingAccount: ImportedNearAccountOwner | null
      readonly matchingWallet: MatchingSoftwareWallet | null
      readonly matchingNearAccountId: string | null
      readonly indexZeroKeyHeldByPrivateKey: boolean
      readonly wordCount?: 12 | 24
    }
  | { readonly status: 'unavailable' }

export async function discoverImportedNearAccountPage(input: {
  readonly walletId: string
  readonly accountId: string
  readonly wordCount: 12 | 24
}): Promise<NearImportAccountDiscovery> {
  try {
    return await withNearImportTools(input.walletId, input.accountId, async tools => {
      const ed25519 = await tools.effect.derive('ed25519')
      const mlDsa = input.wordCount === 24 ? await tools.effect.derive('ml-dsa-65') : null
      const config = NEAR_NETWORKS[tools.network]
      const rpc = createConfiguredNearRpcClient({ chainId: config.chainId, rpcUrl: config.rpcUrl })
      return assembleNearImportAccountDiscovery({
        network: tools.network,
        ed25519,
        mlDsaPublicKey: mlDsa?.publicKey ?? null,
        imported: await loadImportedNearAccounts(tools.network, input),
        rpc
      })
    })
  } catch {
    return { status: 'unavailable' }
  }
}

export async function commitImportedNearAccountPage(input: {
  readonly walletId: string
  readonly accountId: string
  readonly wordCount: 12 | 24
  readonly selection: 'implicit' | 'named' | 'bound-implicit'
  readonly nearAccountId: string
  readonly mlDsaFullAccess: boolean
}): Promise<{ readonly status: 'committed' | 'unavailable' }> {
  try {
    const network = DEFAULT_NETWORK === 'mainnet' ? 'mainnet' : 'testnet'
    if (input.selection === 'implicit') {
      return await commitImplicitNearImport(input, network)
    }
    if (input.selection === 'bound-implicit') {
      return await commitBoundImplicitNearImport(input, network)
    }
    const status = await withNearImportTools(input.walletId, input.accountId, async tools => {
      const ed25519FullAccess = input.mlDsaFullAccess
        ? await accountHasEd25519FullAccess(network, input.nearAccountId, tools)
        : false
      const plan = planNearImportAccountCommit({
        network,
        wordCount: input.wordCount,
        accountIndex: tools.accountIndex,
        selection: {
          type: 'named',
          accountId: input.nearAccountId,
          mlDsaFullAccess: input.mlDsaFullAccess,
          ...(ed25519FullAccess ? { ed25519FullAccess: true } : {})
        }
      })
      if (plan.keys.length === 0 && plan.pin === null) return 'unavailable' as const
      await applyNearMnemonicImportPlan(plan, tools.effect, input.nearAccountId, tools.accountIndex)
      await deleteUnplannedKeys(tools, input.walletId, input.accountId, plan)
      return 'committed' as const
    })
    return { status }
  } catch {
    return { status: 'unavailable' }
  }
}

export async function handleNearImportAccountMessage(
  message: Readonly<Record<string, unknown>>
): Promise<NearImportAccountDiscovery | { readonly status: 'committed' | 'unavailable' }> {
  if (message.type === 'NEAR_IMPORT_ACCOUNT_DISCOVER') {
    if (!isScopeMessage(message) || !isWordCount(message.wordCount))
      return { status: 'unavailable' }
    return discoverImportedNearAccountPage({
      walletId: message.walletId,
      accountId: message.accountId,
      wordCount: message.wordCount
    })
  }
  if (message.type === 'NEAR_IMPORT_ACCOUNT_DISCOVER_PHRASE') {
    if (typeof message.mnemonic !== 'string' || !isWordCount(message.wordCount)) {
      return { status: 'unavailable' }
    }
    const mnemonic = parseNearImportMnemonic(message.mnemonic, message.wordCount)
    if (!mnemonic) return { status: 'unavailable' }
    return discoverNearImportAccountFromPhrase(mnemonic, message.wordCount)
  }
  if (message.type === 'NEAR_IMPORT_ACCOUNT_COMMIT') {
    if (
      !isScopeMessage(message) ||
      !isWordCount(message.wordCount) ||
      (message.selection !== 'implicit' &&
        message.selection !== 'named' &&
        message.selection !== 'bound-implicit') ||
      typeof message.nearAccountId !== 'string' ||
      typeof message.mlDsaFullAccess !== 'boolean'
    ) {
      return { status: 'unavailable' }
    }
    return commitImportedNearAccountPage({
      walletId: message.walletId,
      accountId: message.accountId,
      wordCount: message.wordCount,
      selection: message.selection,
      nearAccountId: message.nearAccountId,
      mlDsaFullAccess: message.mlDsaFullAccess
    })
  }
  return { status: 'unavailable' }
}

export async function discoverNearAccountsForPublicKeys(input: {
  readonly network: 'mainnet' | 'testnet'
  readonly ed25519: { readonly publicKey: string; readonly implicitAddress: string }
  readonly mlDsaPublicKey: string | null
  readonly exclude: { readonly walletId: string; readonly accountId: string } | null
}): Promise<NearImportAccountDiscovery> {
  const config = NEAR_NETWORKS[input.network]
  const rpc = createConfiguredNearRpcClient({ chainId: config.chainId, rpcUrl: config.rpcUrl })
  return assembleNearImportAccountDiscovery({
    network: input.network,
    ed25519: input.ed25519,
    mlDsaPublicKey: input.mlDsaPublicKey,
    imported: await loadImportedNearAccounts(input.network, input.exclude),
    rpc
  })
}

async function assembleNearImportAccountDiscovery(input: {
  readonly network: 'mainnet' | 'testnet'
  readonly ed25519: { readonly publicKey: string; readonly implicitAddress: string }
  readonly mlDsaPublicKey: string | null
  readonly imported: LoadedImportedNearAccounts
  readonly rpc: NearReadRpc
  readonly matchingWallet?: Omit<MatchingSoftwareWallet, 'nearAccountId'> | null
}): Promise<NearImportAccountDiscovery> {
  const imported = input.imported.index
  const mlDsaFullAccess = new Set<string>()
  const discovered = await discoverNearAccountCandidates({
    network: input.network,
    publicKeys: input.mlDsaPublicKey
      ? [input.ed25519.publicKey, input.mlDsaPublicKey]
      : [input.ed25519.publicKey],
    flow: 'mnemonic',
    importedAccountIds: new Set(imported.owners.keys()),
    rpc: recordMlDsaFullAccess(input.rpc, input.mlDsaPublicKey, mlDsaFullAccess)
  })
  const namedAccounts = importAccountsFromCandidates(
    discovered.candidates,
    'named',
    input.ed25519.implicitAddress,
    mlDsaFullAccess
  )
  const boundImplicitAccounts = importAccountsFromCandidates(
    discovered.candidates,
    'implicit',
    input.ed25519.implicitAddress,
    mlDsaFullAccess
  )
  const implicitAccess = await readImplicitAccess(input.rpc, input.ed25519, input.mlDsaPublicKey)
  const implicit = implicitAccess.account
  const implicitMlDsaFullAccess = implicitAccess.mlDsaFullAccess
  const implicitEd25519FullAccess = implicitAccess.ed25519FullAccess
  const matchingNearAccountId = input.matchingWallet
    ? listedNearAccountForWallet({
        walletId: input.matchingWallet.walletId,
        namedAccountIds: namedAccounts.map(account => account.accountId),
        boundImplicitAccountIds: boundImplicitAccounts.map(account => account.accountId),
        implicitAddress: input.ed25519.implicitAddress,
        owners: imported.owners
      })
    : null
  return {
    status: 'ready',
    network: input.network,
    implicitAddress: input.ed25519.implicitAddress,
    implicitExists: implicit.status === 'ready',
    implicitBalanceYocto: implicit.status === 'unknown' ? null : implicit.balanceYocto,
    implicitAlreadyImported: imported.owners.has(input.ed25519.implicitAddress),
    implicitMlDsaFullAccess,
    implicitEd25519FullAccess,
    truncated: discovered.truncated,
    namedLookup: discovered.namedLookup,
    namedAccounts,
    boundImplicitAccounts,
    existingAccount: preferredImportedNearAccount({
      namedAccountIds: [
        ...namedAccounts.map(account => account.accountId),
        ...boundImplicitAccounts.map(account => account.accountId)
      ],
      implicitAddress: input.ed25519.implicitAddress,
      owners: imported.owners
    }),
    matchingWallet: input.matchingWallet
      ? {
          walletId: input.matchingWallet.walletId,
          walletName: input.matchingWallet.walletName,
          nearAccountId: matchingNearAccountId
        }
      : null,
    matchingNearAccountId,
    indexZeroKeyHeldByPrivateKey: implicitAddressHeldByNearEd25519PrivateKey(
      input.ed25519.implicitAddress,
      input.imported.privateKeyHold
    )
  }
}

function importAccountsFromCandidates(
  candidates: readonly {
    readonly accountId: string
    readonly kind: 'named' | 'implicit'
    readonly balanceYocto: string | null
    readonly alreadyImported: boolean
  }[],
  kind: 'named' | 'implicit',
  implicitAddress: string,
  mlDsaFullAccess: ReadonlySet<string>
): NearImportNamedAccount[] {
  return candidates
    .flatMap(candidate => {
      if (
        candidate.kind !== kind ||
        candidate.accountId === implicitAddress ||
        nearImportPreviewCandidate({ accountId: candidate.accountId, kind }) === null
      ) {
        return []
      }
      return [
        {
          accountId: candidate.accountId,
          balanceYocto: readYocto(candidate.balanceYocto),
          alreadyImported: candidate.alreadyImported,
          mlDsaFullAccess: mlDsaFullAccess.has(candidate.accountId)
        }
      ]
    })
    .sort(compareNearImportAccounts)
}

function compareNearImportAccounts(
  left: NearImportNamedAccount,
  right: NearImportNamedAccount
): number {
  const leftBalance = left.balanceYocto === null ? -1n : BigInt(left.balanceYocto)
  const rightBalance = right.balanceYocto === null ? -1n : BigInt(right.balanceYocto)
  if (leftBalance === rightBalance) return left.accountId.localeCompare(right.accountId)
  return leftBalance > rightBalance ? -1 : 1
}

async function commitBoundImplicitNearImport(
  input: {
    readonly walletId: string
    readonly accountId: string
    readonly wordCount: 12 | 24
    readonly nearAccountId: string
  },
  network: 'mainnet' | 'testnet'
): Promise<{ readonly status: 'committed' | 'unavailable' }> {
  return withNearImportTools(input.walletId, input.accountId, async tools => {
    const ed25519 = await tools.effect.derive('ed25519')
    const mlDsa = input.wordCount === 24 ? await tools.effect.derive('ml-dsa-65') : null
    const config = NEAR_NETWORKS[network]
    const rpc = createConfiguredNearRpcClient({ chainId: config.chainId, rpcUrl: config.rpcUrl })
    const discovered = await assembleNearImportAccountDiscovery({
      network,
      ed25519: { publicKey: ed25519.publicKey, implicitAddress: ed25519.implicitAddress },
      mlDsaPublicKey: mlDsa?.publicKey ?? null,
      imported: await loadImportedNearAccounts(network, {
        walletId: input.walletId,
        accountId: input.accountId
      }),
      rpc
    })
    if (discovered.status !== 'ready') return { status: 'unavailable' }
    const bound = discovered.boundImplicitAccounts.find(
      account => account.accountId === input.nearAccountId
    )
    if (
      !bound ||
      bound.alreadyImported ||
      bound.accountId === ed25519.implicitAddress ||
      input.nearAccountId === ed25519.implicitAddress
    ) {
      return { status: 'unavailable' }
    }
    const ed25519FullAccess = bound.mlDsaFullAccess
      ? (await readOptionalFullAccess(rpc, bound.accountId, ed25519.publicKey)) === true
      : false
    const plan = planNearImportAccountCommit({
      network,
      wordCount: input.wordCount,
      accountIndex: tools.accountIndex,
      selection: {
        type: 'bound-implicit',
        accountId: bound.accountId,
        mlDsaFullAccess: bound.mlDsaFullAccess,
        ...(ed25519FullAccess ? { ed25519FullAccess: true } : {})
      },
      implicitAddress: ed25519.implicitAddress
    })
    if (plan.keys.length === 0 && plan.pin === null) return { status: 'unavailable' }
    await applyNearMnemonicImportPlan(plan, tools.effect, bound.accountId, tools.accountIndex)
    await deleteUnplannedKeys(tools, input.walletId, input.accountId, plan)
    return { status: 'committed' }
  })
}

async function commitImplicitNearImport(
  input: {
    readonly walletId: string
    readonly accountId: string
    readonly wordCount: 12 | 24
    readonly nearAccountId: string
    readonly mlDsaFullAccess: boolean
  },
  network: 'mainnet' | 'testnet'
): Promise<{ readonly status: 'committed' | 'unavailable' }> {
  return withNearImportTools(input.walletId, input.accountId, async tools => {
    const ed25519 = await tools.effect.derive('ed25519')
    const config = NEAR_NETWORKS[network]
    const rpc = createConfiguredNearRpcClient({ chainId: config.chainId, rpcUrl: config.rpcUrl })
    const account = await readImplicitAccount(rpc, ed25519.implicitAddress)
    if (account.status === 'unknown') return { status: 'unavailable' }
    const ed25519FullAccess =
      account.status === 'ready'
        ? await readImplicitFullAccess(rpc, ed25519.implicitAddress, ed25519.publicKey)
        : false
    const plan = planNearImportAccountCommit({
      network,
      wordCount: input.wordCount,
      accountIndex: tools.accountIndex,
      selection: { type: 'implicit', mlDsaFullAccess: input.mlDsaFullAccess },
      implicitAccount: {
        exists: account.status === 'ready',
        ed25519FullAccess
      }
    })
    if (plan.keys.length === 0 && plan.pin === null) return { status: 'unavailable' }
    await applyNearMnemonicImportPlan(plan, tools.effect, null, tools.accountIndex)
    await deleteUnplannedKeys(tools, input.walletId, input.accountId, plan)
    return { status: 'committed' }
  })
}

async function discoverNearImportAccountFromPhrase(
  mnemonic: string,
  wordCount: 12 | 24
): Promise<NearImportAccountDiscovery> {
  const network = DEFAULT_NETWORK === 'mainnet' ? 'mainnet' : 'testnet'
  const config = NEAR_NETWORKS[network]
  try {
    const ed25519 = await deriveEphemeralNearKeys(mnemonic, wordCount, config.chainId)
    const matchingWallet =
      (await backgroundZcashWalletRuntime.findMatchingUnlockedMnemonic(mnemonic)) ?? null
    const rpc = createConfiguredNearRpcClient({ chainId: config.chainId, rpcUrl: config.rpcUrl })
    return await assembleNearImportAccountDiscovery({
      network,
      ed25519,
      mlDsaPublicKey: ed25519.mlDsaPublicKey,
      imported: await loadImportedNearAccounts(network, null),
      rpc,
      matchingWallet
    })
  } catch {
    return { status: 'unavailable' }
  }
}

function parseNearImportMnemonic(value: string, wordCount: 12 | 24): string | null {
  const mnemonic = value.trim().split(/\s+/).join(' ')
  if (mnemonic.split(' ').length !== wordCount) return null
  if (!validateMnemonic(mnemonic, wordlist)) return null
  return mnemonic
}

async function deriveEphemeralNearKeys(
  mnemonic: string,
  wordCount: 12 | 24,
  chainId: 'near:mainnet' | 'near:testnet'
): Promise<{
  readonly publicKey: string
  readonly implicitAddress: string
  readonly mlDsaPublicKey: string | null
}> {
  const nonce = crypto.randomUUID()
  const password = crypto.randomUUID()
  const binding: Extract<KeyringCommandBinding, { readonly kind: 'credential' }> = {
    kind: 'credential',
    keyDomainId: parseSessionKeyDomainId(`wallet:mnemonic-preview:${nonce}`),
    credentialGenerationId: parseCredentialGenerationId(
      `credential-generation:mnemonic-preview:${nonce}`
    ),
    globalUnlockEpoch: parseGlobalUnlockEpoch(`global-unlock:${nonce}`)
  }
  const client = new MultichainCommandClient(new BackgroundMultichainTransport(), {
    defaultTimeoutMs: 120_000,
    maxTimeoutMs: 120_000
  })
  let operationError: unknown
  try {
    const vault = await client.execute(
      { operation: 'credential.import', binding, payload: { mnemonic, password } },
      parseRawEncryptedVault
    )
    await client.execute(
      { operation: 'credential.unlock', binding, payload: { vault, password } },
      value => value
    )
    const ed25519 = await client.execute(
      {
        operation: 'account.derive-public',
        binding,
        payload: { family: 'near', chainId, accountIndex: NEAR_SHORT_ACCOUNT_INDEX }
      },
      value => readNearDerivedPublicAccount(value, NEAR_SHORT_ACCOUNT_INDEX)
    )
    let mlDsaPublicKey: string | null = null
    if (wordCount === 24) {
      const mlDsa = await client.execute(
        {
          operation: 'account.derive-public',
          binding,
          payload: { family: 'near-ml-dsa-65', chainId, accountIndex: NEAR_SHORT_ACCOUNT_INDEX }
        },
        parseRawNearMlDsaAccessKey
      )
      if (mlDsa.chainId !== chainId) throw new Error('NEAR ML-DSA chain is invalid')
      mlDsaPublicKey = mlDsa.publicKey
    }
    return {
      publicKey: ed25519.publicKey,
      implicitAddress: ed25519.address,
      mlDsaPublicKey
    }
  } catch (error) {
    operationError = error
    throw error
  } finally {
    let cleanupError: unknown
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await client.execute({ operation: 'credential.lock', binding, payload: {} }, value => value)
        cleanupError = undefined
        break
      } catch (error) {
        cleanupError = error
      }
    }
    await client.destroy()
    if (cleanupError !== undefined && operationError === undefined) throw cleanupError
  }
}

export async function deleteUnplannedKeys(
  tools: NearImportTools,
  walletId: string,
  accountId: string,
  plan: NearMnemonicImportPlan
): Promise<void> {
  const planned = new Set(plan.keys.map(key => key.scheme))
  const records = await tools.keys.read({ walletId, accountId, chainId: tools.chainId })
  for (const record of records) {
    if (planned.has(record.scheme)) continue
    await tools.keys.deleteRecord(walletId, accountId, tools.chainId, record.publicKey)
  }
}

function recordMlDsaFullAccess(
  rpc: Pick<NearReadRpc, 'getAccount' | 'getAccessKey'>,
  mlDsaPublicKey: string | null,
  found: Set<string>
): Pick<NearReadRpc, 'getAccount' | 'getAccessKey'> {
  return {
    getAccount: (accountId, signal) => rpc.getAccount(accountId, signal),
    async getAccessKey(accountId, publicKey, signal) {
      const snapshot = await rpc.getAccessKey(accountId, publicKey, signal)
      if (
        mlDsaPublicKey !== null &&
        publicKey === mlDsaPublicKey &&
        snapshot !== null &&
        snapshot.accountId === accountId &&
        snapshot.publicKey === mlDsaPublicKey &&
        snapshot.permission.kind === 'full-access'
      ) {
        found.add(accountId)
      }
      return snapshot
    }
  }
}

async function readImplicitAccess(
  rpc: NearReadRpc,
  ed25519: { readonly publicKey: string; readonly implicitAddress: string },
  mlDsaPublicKey: string | null
): Promise<{
  readonly account: Awaited<ReturnType<typeof readImplicitAccount>>
  readonly ed25519FullAccess: boolean | null
  readonly mlDsaFullAccess: boolean | null
}> {
  const account = await readImplicitAccount(rpc, ed25519.implicitAddress)
  if (account.status !== 'ready') {
    return { account, ed25519FullAccess: null, mlDsaFullAccess: false }
  }
  const ed25519FullAccess = await readOptionalFullAccess(
    rpc,
    ed25519.implicitAddress,
    ed25519.publicKey
  )
  const mlDsaFullAccess =
    mlDsaPublicKey === null
      ? false
      : await readOptionalFullAccess(rpc, ed25519.implicitAddress, mlDsaPublicKey)
  if (ed25519FullAccess === null || mlDsaFullAccess === null) {
    return {
      account: { status: 'unknown' },
      ed25519FullAccess: null,
      mlDsaFullAccess: mlDsaPublicKey === null ? false : null
    }
  }
  return { account, ed25519FullAccess, mlDsaFullAccess }
}

async function accountHasEd25519FullAccess(
  network: 'mainnet' | 'testnet',
  accountId: string,
  tools: NearImportTools
): Promise<boolean> {
  const ed25519 = await tools.effect.derive('ed25519')
  const config = NEAR_NETWORKS[network]
  const rpc = createConfiguredNearRpcClient({ chainId: config.chainId, rpcUrl: config.rpcUrl })
  return (await readOptionalFullAccess(rpc, accountId, ed25519.publicKey)) === true
}

async function readOptionalFullAccess(
  rpc: Pick<NearReadRpc, 'getAccessKey'>,
  accountId: string,
  publicKey: string
): Promise<boolean | null> {
  try {
    return await readImplicitFullAccess(rpc, accountId, publicKey)
  } catch {
    return null
  }
}

async function readImplicitFullAccess(
  rpc: Pick<NearReadRpc, 'getAccessKey'>,
  accountId: string,
  publicKey: string
): Promise<boolean> {
  const snapshot = await rpc.getAccessKey(accountId, publicKey)
  if (snapshot === null) return false
  return (
    snapshot.accountId === accountId &&
    snapshot.publicKey === publicKey &&
    snapshot.permission.kind === 'full-access'
  )
}

async function readImplicitAccount(
  rpc: Pick<NearReadRpc, 'getAccount'>,
  address: string
): Promise<
  | { readonly status: 'missing'; readonly balanceYocto: '0' }
  | { readonly status: 'ready'; readonly balanceYocto: string }
  | { readonly status: 'unknown' }
> {
  try {
    const account = await rpc.getAccount(address)
    if (account === null) return { status: 'missing', balanceYocto: '0' }
    if (account.accountId !== address) return { status: 'unknown' }
    const balanceYocto = readYocto(account.amountRaw)
    if (balanceYocto === null) return { status: 'unknown' }
    return { status: 'ready', balanceYocto }
  } catch {
    return { status: 'unknown' }
  }
}

function readYocto(value: string | null): string | null {
  if (value === null) return null
  try {
    return parseNearYoctoBalance(value)
  } catch {
    return null
  }
}

interface LoadedImportedNearAccounts {
  readonly index: ImportedNearAccountIndex
  readonly privateKeyHold: NearEd25519PrivateKeyHoldInput
}

export async function ownedNearAccountId(walletId: string): Promise<string | null> {
  if (walletId.length === 0) return null
  const network = DEFAULT_NETWORK === 'mainnet' ? 'mainnet' : 'testnet'
  try {
    const read = await readImportedNearAccountIndex(network, null)
    return nearAccountIdOwnedByWallet(read.index.owners, walletId)
  } catch {
    return null
  }
}

async function loadImportedNearAccounts(
  network: 'mainnet' | 'testnet',
  exclude: { readonly walletId: string; readonly accountId: string } | null
): Promise<LoadedImportedNearAccounts> {
  const read = await readImportedNearAccountIndex(network, exclude)
  if (network === 'mainnet' && read.snapshotReady) {
    const store = createExtensionNearIdentityPinStore()
    await Promise.all(
      read.index.orphanPins.map(pin =>
        store
          .delete({ network: 'mainnet', walletId: pin.walletId, accountId: pin.accountId })
          .catch(() => undefined)
      )
    )
  }
  return { index: read.index, privateKeyHold: read.privateKeyHold }
}

async function readImportedNearAccountIndex(
  network: 'mainnet' | 'testnet',
  exclude: { readonly walletId: string; readonly accountId: string } | null
): Promise<{
  readonly index: ImportedNearAccountIndex
  readonly privateKeyHold: NearEd25519PrivateKeyHoldInput
  readonly snapshotReady: boolean
}> {
  const empty = {
    index: indexImportedNearAccounts({ liveAccounts: [], pins: [], exclude }),
    privateKeyHold: { keyDomains: [], chainAccounts: [], addresses: [], pins: [] },
    snapshotReady: false
  }
  const store = createExtensionNearIdentityPinStore()
  let pins: readonly NearIdentityPinRecord[] = []
  if (network === 'mainnet') {
    try {
      pins = await store.list()
    } catch {
      pins = []
    }
  }
  let snapshot: Awaited<ReturnType<typeof readActiveStorageV2Snapshot>>
  try {
    snapshot = await readActiveStorageV2Snapshot(new IndexedDbStorageV2Repository())
  } catch {
    return empty
  }
  if (!snapshot) return empty
  return {
    index: indexImportedNearAccounts({
      liveAccounts: liveNearAccountsFromSnapshot(snapshot, NEAR_NETWORKS[network].chainId),
      pins,
      exclude
    }),
    privateKeyHold: nearPrivateKeyHold(snapshot, pins),
    snapshotReady: true
  }
}

function nearPrivateKeyHold(
  snapshot: StorageV2Snapshot,
  pins: readonly NearIdentityPinRecord[]
): NearEd25519PrivateKeyHoldInput {
  return {
    keyDomains: snapshot.keyDomains.map(domain => ({
      id: domain.id,
      source: nearPrivateKeyHoldSource(domain.source)
    })),
    chainAccounts: snapshot.chainAccounts.map(account => ({
      id: account.id,
      scope: {
        keyDomainId: account.scope.keyDomainId,
        accountId: account.scope.accountId
      }
    })),
    addresses: snapshot.addresses.map(address => ({
      chainAccountId: address.chainAccountId,
      scheme: address.scheme,
      value: address.value
    })),
    pins: pins.map(pin => ({
      walletId: pin.walletId,
      accountId: pin.accountId,
      implicitAddress: pin.implicitAddress
    }))
  }
}

function nearPrivateKeyHoldSource(
  source: StorageV2Snapshot['keyDomains'][number]['source']
): NearEd25519PrivateKeyHoldInput['keyDomains'][number]['source'] {
  if (source.kind !== 'private-key') return { kind: source.kind }
  return {
    kind: source.kind,
    chainFamily: source.chainFamily,
    ...(source.nearKeyType === undefined ? {} : { nearKeyType: source.nearKeyType })
  }
}

function isWordCount(value: unknown): value is 12 | 24 {
  return value === 12 || value === 24
}

function isScopeMessage(message: Readonly<Record<string, unknown>>): message is Readonly<
  Record<string, unknown>
> & {
  readonly walletId: string
  readonly accountId: string
} {
  return typeof message.walletId === 'string' && typeof message.accountId === 'string'
}
