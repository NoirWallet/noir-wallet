import type { ChainAccount } from '@/core/accounts/domain'
import type { AssetRegistry, AssetRegistryEntry } from '@/core/chains/registry'
import { parseAssetDisplayMetadata } from '@/core/chains/registry'
import {
  decodeNearContractId,
  isNearPortfolioContractId,
  nearFungibleAssetId,
  nearPortfolioPrivateAccountId,
  selectNearPortfolioTokens,
  NEAR_PORTFOLIO_INVENTORY_LIMIT,
  type NearPortfolioPrivateExecution,
  type NearPortfolioTokenCandidate
} from '@/core/chains/near/near-portfolio-assets'
import type {
  PortfolioBalanceSnapshot,
  PortfolioReadErrorCode,
  PortfolioSourceSnapshot
} from '@/core/portfolio'

import { readNearBalances, type NearFungibleTokenDefinition } from './near-balance-reader'
import {
  type NearAccountTokenInventoryClient,
  type NearIndexedFungibleTokenBalance
} from './near-fastnear-client'
import { readNearAccountId } from './near-rpc-codecs'
import { NearRpcError, type NearReadRpc, type NearRpcErrorCode } from './near-rpc-types'

export interface ReadNearPortfolioSourceInput {
  readonly chainAccount: ChainAccount
  readonly assets: AssetRegistry
  readonly rpc: Pick<
    NearReadRpc,
    'assertExpectedChain' | 'getAccount' | 'getFinalBlock' | 'getFungibleTokenBalance'
  > &
    Partial<Pick<NearReadRpc, 'viewFunction'>>
  readonly tokenInventory?: NearAccountTokenInventoryClient
  readonly privateExecution?: NearPortfolioPrivateExecution
  readonly userEnabledAssetIds?: ReadonlySet<string>
  readonly onDetectedTokens?: (
    tokens: readonly NearPortfolioTokenCandidate[]
  ) => Promise<void> | void
  readonly signal?: AbortSignal
  readonly now?: () => number
}

function mapErrorCode(code: NearRpcErrorCode): PortfolioReadErrorCode {
  switch (code) {
    case 'rate-limited':
      return 'rate-limited'
    case 'unauthorized':
      return 'unauthorized'
    case 'invalid-response':
    case 'chain-mismatch':
      return 'invalid-response'
    case 'network-unavailable':
    case 'timeout':
      return 'network-unavailable'
    case 'account-not-found':
    case 'access-key-not-found':
    case 'transaction-not-found':
    case 'rpc-error':
    case 'cancelled':
      return 'unknown'
  }
}

function parseAccountId(chainAccount: ChainAccount): string {
  if (chainAccount.identity.kind !== 'account-identifier') {
    throw new Error('NEAR Portfolio requires an account-identifier binding')
  }
  if (
    chainAccount.derivation.scheme !== 'slip10' &&
    chainAccount.derivation.scheme !== 'imported'
  ) {
    throw new Error('NEAR Portfolio ChainAccount uses an unsupported derivation scheme')
  }
  return readNearAccountId(chainAccount.identity.value, 'NEAR Portfolio account ID')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function tokenCandidate(
  chainId: string,
  contractId: string,
  metadata: Readonly<{ name: string; symbol: string; decimals: number; iconUrl?: string }>,
  discovered: boolean
): NearPortfolioTokenCandidate {
  return Object.freeze({
    contractId,
    assetId: nearFungibleAssetId(chainId, contractId),
    symbol: metadata.symbol,
    decimals: metadata.decimals,
    name: metadata.name,
    ...(metadata.iconUrl ? { iconUrl: metadata.iconUrl } : {}),
    discovered
  })
}

function registeredToken(
  chainId: string,
  entry: AssetRegistryEntry
): NearPortfolioTokenCandidate | null {
  if (entry.asset.kind !== 'token' || entry.asset.namespace !== 'nep141') return null
  if (entry.asset.chainId !== chainId) return null
  const contractId = decodeNearContractId(entry.asset.reference)
  if (!isNearPortfolioContractId(contractId)) return null
  return tokenCandidate(chainId, contractId, entry.metadata, entry.source === 'discovered')
}

type NearInventoryRead =
  | { readonly ok: true; readonly rows: readonly NearIndexedFungibleTokenBalance[] }
  | { readonly ok: false }

async function readInventory(
  client: NearAccountTokenInventoryClient,
  accountId: string,
  signal: AbortSignal | undefined
): Promise<NearInventoryRead> {
  try {
    const rows = await client.getFungibleTokenBalances(accountId, signal)
    return {
      ok: true,
      rows: Array.isArray(rows) ? rows.slice(0, NEAR_PORTFOLIO_INVENTORY_LIMIT) : []
    }
  } catch (error) {
    if (signal?.aborted) throw error
    return { ok: false }
  }
}

function inventoryRows(read: NearInventoryRead): readonly NearIndexedFungibleTokenBalance[] {
  return read.ok ? read.rows : []
}

const NEAR_METADATA_CONCURRENCY = 4

async function mapWithConcurrency<T>(
  values: readonly T[],
  mapper: (value: T) => Promise<void>
): Promise<void> {
  let nextIndex = 0
  const workers = Array.from(
    { length: Math.min(NEAR_METADATA_CONCURRENCY, values.length) },
    async () => {
      while (nextIndex < values.length) {
        const index = nextIndex
        nextIndex += 1
        await mapper(values[index]!)
      }
    }
  )
  await Promise.all(workers)
}

function nonZeroHolding(row: NearIndexedFungibleTokenBalance): boolean {
  return (
    row.amountRaw !== null && row.amountRaw !== '0' && /^(?:0|[1-9][0-9]*)$/.test(row.amountRaw)
  )
}

function isDisallowedNearTokenIconUrl(value: string): boolean {
  try {
    const url = new URL(value)
    const host = url.hostname.toLowerCase()
    return (
      url.protocol === 'ipfs:' ||
      url.pathname.toLowerCase().includes('/ipfs/') ||
      host === 'ipfs.io' ||
      host.startsWith('ipfs.') ||
      host.includes('.ipfs.') ||
      host === 'cloudflare-ipfs.com' ||
      host === 'dweb.link' ||
      host === 'gateway.pinata.cloud' ||
      host === 'nftstorage.link'
    )
  } catch {
    return true
  }
}

/** Keeps only the https icon form already accepted by asset metadata. Data and IPFS icons stay off the record. */
function readNearTokenIconUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined
  try {
    const parsed = parseAssetDisplayMetadata({
      name: 'Token',
      symbol: 'T',
      decimals: 0,
      iconUrl: value
    })
    if (!parsed.iconUrl || isDisallowedNearTokenIconUrl(parsed.iconUrl)) return undefined
    return parsed.iconUrl
  } catch {
    return undefined
  }
}

async function readHoldingMetadata(
  rpc: ReadNearPortfolioSourceInput['rpc'],
  contractId: string,
  signal: AbortSignal | undefined
): Promise<Readonly<{ name: string; symbol: string; decimals: number; iconUrl?: string }> | null> {
  if (!rpc.viewFunction) return null
  try {
    const value = await rpc.viewFunction(contractId, 'ft_metadata', {}, { signal })
    if (!isRecord(value)) return null
    const metadata = parseAssetDisplayMetadata({
      name: value.name,
      symbol: value.symbol,
      decimals: value.decimals
    })
    const iconUrl = readNearTokenIconUrl(value.icon)
    return Object.freeze({
      name: metadata.name,
      symbol: metadata.symbol,
      decimals: metadata.decimals,
      ...(iconUrl ? { iconUrl } : {})
    })
  } catch (error) {
    if (signal?.aborted || (error instanceof NearRpcError && error.code === 'cancelled'))
      throw error
    return null
  }
}

function splitRaw(
  mainRaw: bigint,
  privateOnchainRaw: bigint,
  updatedAt: number
): PortfolioBalanceSnapshot {
  const confidentialRaw = 0n
  const privateRaw = privateOnchainRaw + confidentialRaw
  return Object.freeze({
    assetId: '',
    totalRaw: (mainRaw + privateRaw).toString(),
    spendableRaw: (mainRaw + privateOnchainRaw).toString(),
    availableRaw: (mainRaw + privateOnchainRaw).toString(),
    pendingRaw: '0',
    mainRaw: mainRaw.toString(),
    privateRaw: privateRaw.toString(),
    privateOnchainRaw: privateOnchainRaw.toString(),
    confidentialRaw: confidentialRaw.toString(),
    updatedAt
  })
}

export async function readNearPortfolioSource(
  input: ReadNearPortfolioSourceInput
): Promise<PortfolioSourceSnapshot> {
  const accountId = parseAccountId(input.chainAccount)
  const chainId = input.chainAccount.scope.chainId
  const nativeAssetId = `${chainId}/slip44:397`
  const nativeAsset = input.assets.resolve(nativeAssetId)
  if (
    nativeAsset.asset.chainId !== chainId ||
    nativeAsset.asset.kind !== 'native' ||
    nativeAsset.asset.namespace !== 'slip44' ||
    nativeAsset.asset.reference !== '397'
  ) {
    throw new Error('NEAR Portfolio native asset binding is invalid')
  }
  const privateAccountId = nearPortfolioPrivateAccountId(input.privateExecution, accountId)
  try {
    const registered = [
      ...input.assets.list(chainId),
      ...input.assets.listQuarantined(chainId)
    ].flatMap(entry => {
      const token = registeredToken(chainId, entry)
      return token ? [token] : []
    })
    const byContract = new Map(registered.map(token => [token.contractId, token]))
    const enabled = new Set(input.userEnabledAssetIds ?? [])
    const userEnabled = registered.filter(token => enabled.has(token.assetId))
    const bundled = registered.filter(token => {
      const entry = input.assets.inspect(token.assetId)
      return entry?.source === 'bundled'
    })
    const inventoryPresent = input.tokenInventory !== undefined
    const mainInventory = inventoryPresent
      ? await readInventory(input.tokenInventory, accountId, input.signal)
      : ({ ok: true, rows: [] } satisfies NearInventoryRead)
    const peaInventory = privateAccountId
      ? inventoryPresent
        ? await readInventory(input.tokenInventory, privateAccountId, input.signal)
        : ({ ok: true, rows: [] } satisfies NearInventoryRead)
      : ({ ok: true, rows: [] } satisfies NearInventoryRead)
    const inventoryFailed =
      inventoryPresent && (!mainInventory.ok || (privateAccountId !== null && !peaInventory.ok))
    const mainInventoryRows = inventoryRows(mainInventory)
    const peaInventoryRows = inventoryRows(peaInventory)
    const inventories = [...mainInventoryRows, ...peaInventoryRows].slice(
      0,
      NEAR_PORTFOLIO_INVENTORY_LIMIT
    )
    const plans: Array<{
      contractId: string
      known: NearPortfolioTokenCandidate | null
    }> = []
    const seenHoldings = new Set<string>()
    for (const row of inventories) {
      if (!nonZeroHolding(row) || seenHoldings.has(row.contractId)) continue
      if (!isNearPortfolioContractId(row.contractId)) continue
      seenHoldings.add(row.contractId)
      plans.push({
        contractId: row.contractId,
        known: byContract.get(row.contractId) ?? null
      })
    }
    const metadataByContract = new Map<
      string,
      Readonly<{ name: string; symbol: string; decimals: number; iconUrl?: string }> | null
    >()
    await mapWithConcurrency(
      plans.filter(plan => !plan.known || (plan.known.discovered && !plan.known.iconUrl)),
      async plan => {
        metadataByContract.set(
          plan.contractId,
          await readHoldingMetadata(input.rpc, plan.contractId, input.signal)
        )
      }
    )
    const holdings: NearPortfolioTokenCandidate[] = []
    for (const plan of plans) {
      const known = plan.known
      if (known && !(known.discovered && !known.iconUrl)) {
        holdings.push(known)
        continue
      }
      const metadata = metadataByContract.get(plan.contractId) ?? null
      if (known) {
        holdings.push(
          metadata?.iconUrl
            ? tokenCandidate(
                chainId,
                plan.contractId,
                {
                  name: known.name,
                  symbol: known.symbol,
                  decimals: known.decimals,
                  iconUrl: metadata.iconUrl
                },
                true
              )
            : known
        )
        continue
      }
      if (!metadata) continue
      holdings.push(tokenCandidate(chainId, plan.contractId, metadata, true))
    }
    // A failed inventory is not a successful empty list. Restore bundled and
    // registered tokens so known contracts can still be read over RPC.
    const useIndexedSelection = inventoryPresent && !inventoryFailed
    // A null indexed amount is not a holding. Registered tokens with that row still
    // need one ft_balance_of. Tokens a successful index omitted stay at zero.
    const nullAmountContracts = new Set(
      useIndexedSelection
        ? inventories.flatMap(row =>
            row.amountRaw === null && isNearPortfolioContractId(row.contractId)
              ? [row.contractId]
              : []
          )
        : []
    )
    const selected = selectNearPortfolioTokens({
      userEnabled,
      holdings,
      bundled: useIndexedSelection ? [] : bundled,
      registered: useIndexedSelection
        ? registered.filter(token => nullAmountContracts.has(token.contractId))
        : registered.filter(token => input.assets.inspect(token.assetId)?.source !== 'bundled')
    })
    const trustedTokens: readonly NearFungibleTokenDefinition[] = selected.map(token =>
      Object.freeze({
        contractId: token.contractId,
        symbol: token.symbol,
        decimals: token.decimals
      })
    )
    const readAccount = (nextAccountId: string, inventory: NearInventoryRead) =>
      readNearBalances({
        chainId,
        accountId: nextAccountId,
        rpc: input.rpc,
        allowMissingAccount: true,
        trustedTokens,
        ...(inventoryPresent && inventory.ok
          ? {
              tokenInventory: {
                getFungibleTokenBalances: async () =>
                  inventory.rows.filter(
                    row =>
                      row.amountRaw === null ||
                      (typeof row.amountRaw === 'string' &&
                        /^(?:0|[1-9][0-9]*)$/.test(row.amountRaw))
                  )
              }
            }
          : {}),
        ...(input.signal === undefined ? {} : { signal: input.signal }),
        ...(input.now === undefined ? {} : { now: input.now })
      })
    const main = await readAccount(accountId, mainInventory)
    const pea = privateAccountId ? await readAccount(privateAccountId, peaInventory) : null
    if (inventoryFailed) {
      const unreadSelectedToken = selected.some(token => {
        if (!mainInventory.ok && !main.tokens.some(read => read.contractId === token.contractId)) {
          return true
        }
        return Boolean(
          pea && !peaInventory.ok && !pea.tokens.some(read => read.contractId === token.contractId)
        )
      })
      if (unreadSelectedToken) {
        throw new Error('NEAR portfolio token balances are unavailable')
      }
    }
    const updatedAt = Math.max(main.updatedAt, pea?.updatedAt ?? 0)
    const mainTokens = new Map(main.tokens.map(token => [token.assetId, BigInt(token.amountRaw)]))
    const peaTokens = new Map(
      (pea?.tokens ?? []).map(token => [token.assetId, BigInt(token.amountRaw)])
    )
    const native = splitRaw(
      BigInt(main.native.amountRaw) + BigInt(main.native.lockedRaw),
      pea ? BigInt(pea.native.amountRaw) + BigInt(pea.native.lockedRaw) : 0n,
      updatedAt
    )
    const nativeSpendable = (
      BigInt(main.native.amountRaw) + BigInt(pea?.native.amountRaw ?? '0')
    ).toString()
    const visible = selected.filter(token => {
      if (enabled.has(token.assetId)) return true
      const amount = (mainTokens.get(token.assetId) ?? 0n) + (peaTokens.get(token.assetId) ?? 0n)
      return amount > 0n
    })
    const detected = visible.filter(token => token.discovered)
    if (detected.length > 0) await input.onDetectedTokens?.(detected)
    return Object.freeze({
      chainAccount: input.chainAccount,
      status: 'ready',
      balances: Object.freeze([
        Object.freeze({
          ...native,
          assetId: nativeAssetId,
          spendableRaw: nativeSpendable,
          availableRaw: nativeSpendable
        }),
        ...visible.map(token => {
          const mainAmount = mainTokens.get(token.assetId) ?? 0n
          const privateAmount = peaTokens.get(token.assetId) ?? 0n
          const balance = splitRaw(mainAmount, privateAmount, updatedAt)
          return Object.freeze({
            ...balance,
            assetId: token.assetId,
            spendableRaw: (mainAmount + privateAmount).toString(),
            availableRaw: (mainAmount + privateAmount).toString()
          })
        })
      ])
    })
  } catch (error) {
    if (error instanceof NearRpcError && error.code === 'cancelled') throw error
    return Object.freeze({
      chainAccount: input.chainAccount,
      status: 'error',
      balances: Object.freeze([]),
      errorCode: error instanceof NearRpcError ? mapErrorCode(error.code) : 'unknown'
    })
  }
}
