import { isPlainRecord as isRecord } from '@/lib/record'
import { parseAssetId } from '@/core/chains/registry'

const EVM_ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/
const REMOTE_ID_PATTERN = /^[-a-z0-9]{1,64}$/

export interface DiscoveredDexPoolMapping {
  readonly assetId: string
  readonly dexScreenerChainId: string
  readonly dexId: string
  readonly pairAddress: string
  readonly baseTokenAddress: string
  readonly quoteTokenAddress: string
  readonly discoveredAt: number
  readonly expiresAt: number
}

export interface UserAssetDexPoolCacheRepository {
  readonly get: (assetId: string) => Promise<DiscoveredDexPoolMapping | null>
  readonly put: (mapping: DiscoveredDexPoolMapping) => Promise<void>
  readonly delete: (assetId: string) => Promise<void>
}

export function normalizeAddress(value: string, label: string): string {
  if (!EVM_ADDRESS_PATTERN.test(value) || /^0x0{40}$/i.test(value)) {
    throw new Error(`Invalid ${label}`)
  }
  return value.toLowerCase()
}

export function normalizeRemoteId(value: string, label: string): string {
  if (!REMOTE_ID_PATTERN.test(value)) throw new Error(`Invalid ${label}`)
  return value
}

export function readTimestamp(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`Invalid ${label}`)
  return value as number
}

export function parseDiscoveredDexPoolMapping(value: unknown): DiscoveredDexPoolMapping {
  if (!isRecord(value)) throw new Error('Invalid discovered DEX Pool mapping')
  const expectedKeys = [
    'assetId',
    'dexScreenerChainId',
    'dexId',
    'pairAddress',
    'baseTokenAddress',
    'quoteTokenAddress',
    'discoveredAt',
    'expiresAt'
  ]
  if (
    Object.keys(value).length !== expectedKeys.length ||
    !expectedKeys.every(key => Object.prototype.hasOwnProperty.call(value, key)) ||
    typeof value.assetId !== 'string' ||
    typeof value.dexScreenerChainId !== 'string' ||
    typeof value.dexId !== 'string' ||
    typeof value.pairAddress !== 'string' ||
    typeof value.baseTokenAddress !== 'string' ||
    typeof value.quoteTokenAddress !== 'string'
  ) {
    throw new Error('Invalid discovered DEX Pool mapping')
  }
  const asset = parseAssetId(value.assetId)
  if (asset.namespace !== 'erc20' || !asset.chainId.startsWith('eip155:')) {
    throw new Error('Discovered DEX Pool must belong to an ERC-20 asset')
  }
  const assetReference = normalizeAddress(asset.reference, 'ERC-20 token address')
  const assetId = `${asset.chainId}/erc20:${assetReference}`
  const baseTokenAddress = normalizeAddress(value.baseTokenAddress, 'DEX base token address')
  if (baseTokenAddress !== assetReference) {
    throw new Error('Discovered DEX Pool base token does not match its AssetId')
  }
  const discoveredAt = readTimestamp(value.discoveredAt, 'Pool discovery timestamp')
  const expiresAt = readTimestamp(value.expiresAt, 'Pool discovery expiry')
  if (expiresAt <= discoveredAt) throw new Error('Invalid Pool discovery expiry')
  return Object.freeze({
    assetId,
    dexScreenerChainId: normalizeRemoteId(value.dexScreenerChainId, 'DEX Screener chain ID'),
    dexId: normalizeRemoteId(value.dexId, 'DEX ID'),
    pairAddress: normalizeAddress(value.pairAddress, 'DEX pair address'),
    baseTokenAddress,
    quoteTokenAddress: normalizeAddress(value.quoteTokenAddress, 'DEX quote token address'),
    discoveredAt,
    expiresAt
  })
}
