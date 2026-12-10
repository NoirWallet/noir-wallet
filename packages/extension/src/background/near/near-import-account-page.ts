import { NEAR_IDENTITY_PIN_STORAGE_KEY } from '@/background/near/near-identity-pin'
import { NEAR_NETWORKS } from '@/config/networks'
import {
  applyNearMnemonicImportPlan,
  parseNearYoctoBalance,
  planNearImportAccountCommit,
  type NearMnemonicImportPlan
} from '@/core/chains/near/mnemonic-import'
import { discoverNearAccountCandidates } from '@/infrastructure/chains/near/discovery'
import { createConfiguredNearRpcClient } from '@/infrastructure/chains/near/near-configured-rpc-client'
import type { NearReadRpc } from '@/infrastructure/chains/near/near-rpc-types'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'

import { withNearImportTools, type NearImportTools } from './near-mnemonic-import'

export interface NearImportNamedAccount {
  readonly accountId: string
  readonly balanceYocto: string | null
  readonly alreadyImported: boolean
  readonly mlDsaFullAccess: boolean
}

export type NearImportAccountDiscovery =
  | {
      readonly status: 'ready'
      readonly network: 'mainnet' | 'testnet'
      readonly implicitAddress: string
      readonly implicitExists: boolean
      readonly implicitBalanceYocto: string | null
      readonly implicitAlreadyImported: boolean
      readonly implicitMlDsaFullAccess: boolean | null
      readonly truncated: boolean
      readonly namedAccounts: readonly NearImportNamedAccount[]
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
      const network = tools.network
      const config = NEAR_NETWORKS[network]
      const rpc = createConfiguredNearRpcClient({ chainId: config.chainId, rpcUrl: config.rpcUrl })
      const mlDsaFullAccess = new Set<string>()
      const imported = await otherPinnedNearAccountIds(input)
      const discovered = await discoverNearAccountCandidates({
        network,
        publicKeys: mlDsa ? [ed25519.publicKey, mlDsa.publicKey] : [ed25519.publicKey],
        flow: 'mnemonic',
        importedAccountIds: imported,
        rpc: recordMlDsaFullAccess(rpc, mlDsa?.publicKey ?? null, mlDsaFullAccess)
      })
      const namedAccounts = discovered.candidates.flatMap(candidate => {
        if (candidate.kind !== 'named' || candidate.accountId === ed25519.implicitAddress) return []
        return [
          {
            accountId: candidate.accountId,
            balanceYocto: readYocto(candidate.balanceYocto),
            alreadyImported: candidate.alreadyImported,
            mlDsaFullAccess: mlDsaFullAccess.has(candidate.accountId)
          }
        ]
      })
      const implicit = await readImplicitAccount(rpc, ed25519.implicitAddress)
      if (implicit.status === 'unknown' && namedAccounts.length === 0) {
        return { status: 'unavailable' as const }
      }
      const implicitMlDsaFullAccess =
        mlDsa && implicit.status === 'ready'
          ? await readImplicitMlDsaFullAccess(rpc, ed25519.implicitAddress, mlDsa.publicKey)
          : false
      return {
        status: 'ready' as const,
        network,
        implicitAddress: ed25519.implicitAddress,
        implicitExists: implicit.status === 'ready',
        implicitBalanceYocto: implicit.status === 'unknown' ? null : implicit.balanceYocto,
        implicitAlreadyImported: imported.has(ed25519.implicitAddress),
        implicitMlDsaFullAccess,
        truncated: discovered.truncated,
        namedAccounts
      }
    })
  } catch {
    return { status: 'unavailable' }
  }
}

export async function commitImportedNearAccountPage(input: {
  readonly walletId: string
  readonly accountId: string
  readonly wordCount: 12 | 24
  readonly selection: 'implicit' | 'named'
  readonly nearAccountId: string
  readonly mlDsaFullAccess: boolean
}): Promise<{ readonly status: 'committed' | 'unavailable' }> {
  try {
    const network = DEFAULT_NETWORK === 'mainnet' ? 'mainnet' : 'testnet'
    const plan = planNearImportAccountCommit({
      network,
      wordCount: input.wordCount,
      selection:
        input.selection === 'named'
          ? {
              type: 'named',
              accountId: input.nearAccountId,
              mlDsaFullAccess: input.mlDsaFullAccess
            }
          : { type: 'implicit', mlDsaFullAccess: input.mlDsaFullAccess }
    })
    if (plan.keys.length === 0 && plan.pin === null) return { status: 'unavailable' }
    await withNearImportTools(input.walletId, input.accountId, async tools => {
      await applyNearMnemonicImportPlan(
        plan,
        tools.effect,
        input.selection === 'named' ? input.nearAccountId : null
      )
      await deleteUnplannedKeys(tools, input.walletId, input.accountId, plan)
    })
    return { status: 'committed' }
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
  if (message.type === 'NEAR_IMPORT_ACCOUNT_COMMIT') {
    if (
      !isScopeMessage(message) ||
      !isWordCount(message.wordCount) ||
      (message.selection !== 'implicit' && message.selection !== 'named') ||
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

async function deleteUnplannedKeys(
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

async function readImplicitMlDsaFullAccess(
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

async function otherPinnedNearAccountIds(current: {
  readonly walletId: string
  readonly accountId: string
}): Promise<Set<string>> {
  try {
    const stored = await chrome.storage.local.get(NEAR_IDENTITY_PIN_STORAGE_KEY)
    const value = stored[NEAR_IDENTITY_PIN_STORAGE_KEY]
    if (typeof value !== 'object' || value === null || !('pins' in value)) return new Set()
    const pins = value.pins
    if (!Array.isArray(pins)) return new Set()
    const ids = new Set<string>()
    for (const pin of pins) {
      if (typeof pin !== 'object' || pin === null) continue
      const record = pin as { walletId?: unknown; accountId?: unknown; accountIds?: unknown }
      if (record.walletId === current.walletId && record.accountId === current.accountId) continue
      if (!Array.isArray(record.accountIds)) continue
      for (const id of record.accountIds) {
        if (typeof id === 'string') ids.add(id)
      }
    }
    return ids
  } catch {
    return new Set()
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
