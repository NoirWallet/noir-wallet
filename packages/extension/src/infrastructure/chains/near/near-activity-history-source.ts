import type { ActivityItem, ActivityScope, ActivitySegment } from '@/core/activity'
import { nearBlocksApiOrigin } from '@/core/chains/near/access-keys/nearblocks-public-key'
import type { AssetId, ChainId } from '@/core/chains/domain'
import { parseAssetId, parseChainId } from '@/core/chains/registry'
import { FetchResponseTooLargeError, request, type RequestOptions } from '@/lib/fetch'

import {
  groupNearActivityLegs,
  nearActivityGroupKey,
  type NearActivityGroup,
  type NearActivityLeg
} from './near-activity-group'
import { readNearAccountId } from './near-rpc-codecs'

const TRANSFERS_API_ORIGIN = 'https://transfers.main.fastnear.com'
const REQUEST_TIMEOUT_MS = 8_000
const MAXIMUM_RESPONSE_BYTES = 1024 * 1024
const TRANSFERS_PER_DIRECTION = 50
const KEY_TRANSACTIONS_PER_PAGE = 25
const NEAR_ACTION_PUBLIC_KEY_LIMIT = 4_096
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/

export interface NearAddressActivityResult {
  readonly items: readonly ActivityItem[]
  readonly keyActionsFailed: boolean
}

export interface NearActivityHistorySource {
  readonly readAddressActivity: (
    input: ReadNearAddressActivityInput
  ) => Promise<NearAddressActivityResult>
}

export interface ReadNearAddressActivityInput {
  readonly scope: ActivityScope
  readonly address: string
}

export interface NearActivityHistorySourceConfig {
  readonly chainId: string
  readonly fetchImpl?: typeof fetch
}

interface ListedNearKeyAction {
  readonly hash: string
  readonly action: 'add-key' | 'delete-key'
  readonly timestamp: number
  readonly blockHeight?: number
}

function readRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error('Invalid FastNear transfer response')
  return value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function parseRawInteger(value: unknown, label: string): bigint {
  if (typeof value !== 'string' || value.length > 128 || !/^-?(?:0|[1-9][0-9]*)$/.test(value)) {
    throw new Error(`Invalid FastNear ${label}`)
  }
  return BigInt(value)
}

function parseSafeIntegerString(value: unknown, label: string): number {
  if (typeof value !== 'string' || !/^(?:0|[1-9][0-9]*)$/.test(value)) {
    throw new Error(`Invalid FastNear ${label}`)
  }
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed)) throw new Error(`Invalid FastNear ${label}`)
  return parsed
}

function parseSafeUnsignedInteger(value: unknown, label: string): number {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value
  return parseSafeIntegerString(value, label)
}

function parseOptionalHash(value: unknown, label: string): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) {
    throw new Error(`Invalid FastNear ${label}`)
  }
  return value
}

function parseOptionalName(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === '') return null
  if (
    typeof value !== 'string' ||
    value.length > 128 ||
    value.trim() !== value ||
    CONTROL_CHARACTERS.test(value)
  ) {
    throw new Error(`Invalid FastNear ${label}`)
  }
  return value
}

function parseTransfers(
  value: unknown,
  direction: NearActivityLeg['direction']
): readonly NearActivityLeg[] {
  const body = readRecord(value)
  if (!Array.isArray(body.transfers) || body.transfers.length > TRANSFERS_PER_DIRECTION) {
    throw new Error('Invalid FastNear transfer response')
  }
  return Object.freeze(
    body.transfers.map(candidate => {
      const transfer = readRecord(candidate)
      const signedAmount = parseRawInteger(transfer.amount, 'transfer amount')
      if (signedAmount === 0n || typeof transfer.asset_id !== 'string') {
        throw new Error('Invalid FastNear transfer response')
      }
      let assetReference: NearActivityLeg['assetReference']
      if (transfer.asset_id === 'native:near') {
        assetReference = 'native'
      } else if (transfer.asset_id.startsWith('nep141:')) {
        assetReference = readNearAccountId(
          transfer.asset_id.slice('nep141:'.length),
          'FastNear transfer asset ID'
        )
      } else if (
        transfer.asset_id.startsWith('nep245:') &&
        transfer.asset_id.length <= 256 &&
        !CONTROL_CHARACTERS.test(transfer.asset_id)
      ) {
        assetReference = null
      } else {
        throw new Error('Invalid FastNear transfer asset ID')
      }
      const transactionId = parseOptionalHash(transfer.transaction_id, 'transfer transaction ID')
      const receiptId =
        parseOptionalHash(transfer.receipt_id, 'transfer receipt ID') ?? transactionId
      if (receiptId === null) throw new Error('Invalid FastNear transfer transaction ID')
      const timestampNanoseconds = parseRawInteger(transfer.block_timestamp, 'transfer timestamp')
      if (timestampNanoseconds < 0n) throw new Error('Invalid FastNear transfer timestamp')
      const timestamp = Number(timestampNanoseconds / 1_000_000n)
      if (!Number.isSafeInteger(timestamp)) throw new Error('Invalid FastNear transfer timestamp')
      const signerId =
        transfer.signer_id === undefined || transfer.signer_id === null
          ? null
          : readNearAccountId(transfer.signer_id, 'FastNear transfer signer')
      return Object.freeze({
        transactionId,
        receiptId,
        methodName: parseOptionalName(transfer.method_name, 'transfer method'),
        transferType: parseOptionalName(transfer.transfer_type, 'transfer type'),
        signerId,
        direction,
        amountRaw: (signedAmount < 0n ? -signedAmount : signedAmount).toString(),
        assetReference,
        otherAccountId: readNearAccountId(
          transfer.other_account_id,
          'FastNear transfer counterparty'
        ),
        timestamp,
        blockHeight: parseSafeIntegerString(transfer.block_height, 'transfer block height'),
        transferIndex: parseSafeUnsignedInteger(transfer.transfer_index, 'transfer index')
      })
    })
  )
}

function assetIdFor(
  chainId: ChainId,
  reference: NearActivityLeg['assetReference']
): AssetId | undefined {
  if (reference === null) return undefined
  return parseAssetId(
    reference === 'native' ? `${chainId}/slip44:397` : `${chainId}/nep141:${reference}`
  ).id
}

function originSegment(
  itemId: string,
  chainId: ChainId,
  transactionHash: string,
  blockHeight: number,
  suffix?: string
): ActivitySegment {
  return Object.freeze({
    id: suffix === undefined ? `${itemId}:origin` : `${itemId}:origin:${suffix}`,
    role: 'origin',
    target: Object.freeze({ kind: 'onchain', chainId }),
    status: 'final',
    evidence: Object.freeze({ transactionHash, blockHeight })
  })
}

function mapTransfer(
  leg: NearActivityLeg,
  scope: ActivityScope,
  accountId: string,
  chainId: ChainId
): ActivityItem {
  const assetId = assetIdFor(chainId, leg.assetReference)
  const transactionHash = nearActivityGroupKey(leg)
  const id = `rpc:near:${transactionHash}:${leg.transferIndex}`
  const sender = leg.direction === 'outgoing' ? accountId : leg.otherAccountId
  const recipient = leg.direction === 'incoming' ? accountId : leg.otherAccountId
  return Object.freeze({
    id,
    source: 'rpc' as const,
    scope,
    kind: 'transfer' as const,
    status: 'final' as const,
    snapshot: Object.freeze({
      schemaVersion: 1 as const,
      direction: leg.direction,
      ...(assetId ? { primaryAmount: Object.freeze({ assetId, amountRaw: leg.amountRaw }) } : {}),
      sender: Object.freeze({ chainId, address: sender }),
      recipient: Object.freeze({ chainId, address: recipient })
    }),
    segments: Object.freeze([originSegment(id, chainId, transactionHash, leg.blockHeight)]),
    completeness: assetId ? ('complete' as const) : ('partial' as const),
    createdAt: leg.timestamp,
    updatedAt: leg.timestamp
  })
}

function mapSwap(
  group: Extract<NearActivityGroup, { readonly kind: 'swap' }>,
  scope: ActivityScope,
  accountId: string,
  chainId: ChainId
): ActivityItem {
  const nativeDeposit = group.attached.find(prep => prep.kind === 'near-deposit')
  const primaryReference =
    nativeDeposit?.kind === 'near-deposit' ? 'native' : group.outgoing.assetReference
  const primaryAmountRaw =
    nativeDeposit?.kind === 'near-deposit' ? nativeDeposit.amountRaw : group.outgoing.amountRaw
  const primaryAssetId = assetIdFor(chainId, primaryReference)
  const counterAssetId = assetIdFor(chainId, group.incoming.assetReference)
  const id = `rpc:near:${group.transactionHash}`
  const segments = [
    originSegment(id, chainId, group.transactionHash, group.blockHeight),
    ...group.attached
      .filter(prep => prep.transactionHash !== group.transactionHash)
      .map(prep =>
        originSegment(id, chainId, prep.transactionHash, prep.blockHeight, prep.transactionHash)
      )
  ]
  return Object.freeze({
    id,
    source: 'rpc' as const,
    scope,
    kind: 'swap' as const,
    status: 'final' as const,
    snapshot: Object.freeze({
      schemaVersion: 1 as const,
      direction: 'outgoing' as const,
      ...(primaryAssetId
        ? { primaryAmount: Object.freeze({ assetId: primaryAssetId, amountRaw: primaryAmountRaw }) }
        : {}),
      ...(counterAssetId
        ? {
            counterAmount: Object.freeze({
              assetId: counterAssetId,
              amountRaw: group.incoming.amountRaw
            })
          }
        : {}),
      sender: Object.freeze({ chainId, address: accountId }),
      recipient: Object.freeze({ chainId, address: accountId })
    }),
    segments: Object.freeze(segments),
    completeness: primaryAssetId && counterAssetId ? ('complete' as const) : ('partial' as const),
    createdAt: group.timestamp,
    updatedAt: group.timestamp
  })
}

function mapContractCall(
  group: Extract<NearActivityGroup, { readonly kind: 'storage-deposit' | 'interaction' }>,
  scope: ActivityScope,
  accountId: string,
  chainId: ChainId
): ActivityItem {
  const recipient =
    group.kind === 'storage-deposit' ? group.recipientAccountId : group.counterpartyAccountId
  const id = `rpc:near:${group.transactionHash}`
  return Object.freeze({
    id,
    source: 'rpc' as const,
    scope,
    kind: 'contract-call' as const,
    status: 'final' as const,
    snapshot: Object.freeze({
      schemaVersion: 1 as const,
      direction: 'contract' as const,
      sender: Object.freeze({ chainId, address: accountId }),
      recipient: Object.freeze({ chainId, address: recipient })
    }),
    segments: Object.freeze([originSegment(id, chainId, group.transactionHash, group.blockHeight)]),
    completeness: 'complete' as const,
    createdAt: group.timestamp,
    updatedAt: group.timestamp
  })
}

function mapGroup(
  group: NearActivityGroup,
  scope: ActivityScope,
  accountId: string,
  chainId: ChainId
): ActivityItem {
  switch (group.kind) {
    case 'transfer':
      return mapTransfer(group.leg, scope, accountId, chainId)
    case 'swap':
      return mapSwap(group, scope, accountId, chainId)
    case 'storage-deposit':
    case 'interaction':
      return mapContractCall(group, scope, accountId, chainId)
  }
}

function dedupeLegs(legs: readonly NearActivityLeg[]): readonly NearActivityLeg[] {
  const deduped = new Map<string, NearActivityLeg>()
  const ordered = [...legs].sort(
    (left, right) => right.timestamp - left.timestamp || left.transferIndex - right.transferIndex
  )
  for (const leg of ordered) {
    const key = `${nearActivityGroupKey(leg)}:${leg.transferIndex}:${leg.direction}`
    if (!deduped.has(key)) deduped.set(key, leg)
  }
  return [...deduped.values()]
}

function parseNearBlocksTimestamp(value: unknown): number | null {
  if (typeof value === 'string' && /^(?:0|[1-9][0-9]*)$/.test(value)) {
    const milliseconds = Number(BigInt(value) / 1_000_000n)
    return Number.isSafeInteger(milliseconds) ? milliseconds : null
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  const milliseconds =
    value >= 1e15
      ? Math.round(value / 1e6)
      : value >= 1e12
        ? Math.round(value)
        : Math.round(value * 1000)
  return Number.isSafeInteger(milliseconds) ? milliseconds : null
}

function parseNearBlocksBlockHeight(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value
  if (typeof value === 'string' && /^(?:0|[1-9][0-9]*)$/.test(value)) {
    const parsed = Number(value)
    if (Number.isSafeInteger(parsed)) return parsed
  }
  return undefined
}

function parseNearBlocksHash(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) return null
  if (value.trim() !== value || CONTROL_CHARACTERS.test(value)) return null
  return value
}

function keyAction(value: unknown): 'add-key' | 'delete-key' | null {
  if (!isRecord(value) || !Array.isArray(value.actions)) return null
  for (const action of value.actions) {
    if (!isRecord(action)) continue
    if (action.action === 'ADD_KEY') return 'add-key'
    if (action.action === 'DELETE_KEY') return 'delete-key'
  }
  return null
}

function parseListedKeyActions(value: unknown): readonly ListedNearKeyAction[] {
  if (!isRecord(value) || !Array.isArray(value.txns)) {
    throw new Error('Invalid NearBlocks transaction list')
  }
  const listed = new Map<string, ListedNearKeyAction>()
  for (const candidate of value.txns.slice(0, KEY_TRANSACTIONS_PER_PAGE)) {
    if (!isRecord(candidate)) continue
    const hash = parseNearBlocksHash(candidate.transaction_hash)
    const action = keyAction(candidate)
    if (!hash || !action || listed.has(hash)) continue
    const timestamp = parseNearBlocksTimestamp(candidate.block_timestamp)
    if (timestamp === null) continue
    const block = isRecord(candidate.block) ? candidate.block.block_height : candidate.block_height
    const blockHeight = parseNearBlocksBlockHeight(block)
    listed.set(
      hash,
      Object.freeze({
        hash,
        action,
        timestamp,
        ...(blockHeight === undefined ? {} : { blockHeight })
      })
    )
  }
  return [...listed.values()]
}

function parseActionArgs(value: unknown): Record<string, unknown> | null {
  if (isRecord(value)) return value
  if (typeof value !== 'string') return null
  try {
    const parsed: unknown = JSON.parse(value)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

function actionList(value: unknown): readonly unknown[] {
  if (!isRecord(value)) return []
  if (Array.isArray(value.actions)) return value.actions
  if (isRecord(value.data) && Array.isArray(value.data.actions)) return value.data.actions
  const first = Array.isArray(value.txns) ? value.txns[0] : undefined
  return isRecord(first) && Array.isArray(first.actions) ? first.actions : []
}

function readActionPublicKey(
  value: unknown,
  action: ListedNearKeyAction['action']
): string | undefined {
  const expected = action === 'add-key' ? 'ADD_KEY' : 'DELETE_KEY'
  for (const candidate of actionList(value)) {
    if (!isRecord(candidate) || candidate.action !== expected) continue
    const args = parseActionArgs(candidate.args)
    const publicKey = args?.public_key
    if (
      typeof publicKey !== 'string' ||
      publicKey.length === 0 ||
      publicKey.length > NEAR_ACTION_PUBLIC_KEY_LIMIT ||
      publicKey.trim() !== publicKey ||
      CONTROL_CHARACTERS.test(publicKey)
    ) {
      continue
    }
    return publicKey
  }
  return undefined
}

function mapKeyAction(
  action: ListedNearKeyAction,
  scope: ActivityScope,
  chainId: ChainId,
  publicKey: string | undefined
): ActivityItem {
  const id = `rpc:near:key:${action.hash}`
  return Object.freeze({
    id,
    source: 'rpc' as const,
    scope,
    kind: 'contract-call' as const,
    status: 'final' as const,
    snapshot: Object.freeze({
      schemaVersion: 1 as const,
      direction: 'self' as const,
      nearAction: Object.freeze({
        schemaVersion: 1 as const,
        action: action.action,
        ...(publicKey === undefined ? {} : { publicKey })
      })
    }),
    segments: Object.freeze([
      Object.freeze({
        id: `${id}:origin`,
        role: 'origin' as const,
        target: Object.freeze({ kind: 'onchain' as const, chainId }),
        status: 'final' as const,
        evidence: Object.freeze({
          transactionHash: action.hash,
          ...(action.blockHeight === undefined ? {} : { blockHeight: action.blockHeight })
        })
      })
    ]),
    completeness: 'complete' as const,
    createdAt: action.timestamp,
    updatedAt: action.timestamp
  })
}

export function createNearActivityHistorySource(
  config: NearActivityHistorySourceConfig
): NearActivityHistorySource {
  const chain = parseChainId(config.chainId)
  if (chain.namespace !== 'near' || chain.reference !== 'mainnet') {
    throw new Error('FastNear transfer history supports NEAR mainnet only')
  }
  const readJson = async (url: string, init: RequestOptions, label: string): Promise<unknown> => {
    const response = await request(url, {
      ...init,
      responseType: 'response',
      timeoutMs: REQUEST_TIMEOUT_MS,
      maxBytes: MAXIMUM_RESPONSE_BYTES,
      fetcher: config.fetchImpl,
      acceptHttpErrors: 'status-only'
    }).catch(error => {
      if (error instanceof FetchResponseTooLargeError) {
        throw new Error(`${label} response is too large`)
      }
      throw error
    })
    if (!response.ok) throw new Error(`${label} request failed with HTTP ${response.status}`)
    return response.json().catch(() => {
      throw new Error(`Invalid ${label} response`)
    })
  }
  const readDirection = async (
    accountId: string,
    direction: NearActivityLeg['direction']
  ): Promise<readonly NearActivityLeg[]> => {
    const decoded = await readJson(
      `${TRANSFERS_API_ORIGIN}/v0/transfers`,
      {
        json: {
          account_id: accountId,
          direction: direction === 'incoming' ? 'receiver' : 'sender',
          desc: true,
          limit: TRANSFERS_PER_DIRECTION,
          ignore_system: true
        }
      },
      'FastNear transfer'
    )
    return parseTransfers(decoded, direction)
  }
  const readKeyActions = async (
    accountId: string,
    scope: ActivityScope
  ): Promise<NearAddressActivityResult> => {
    try {
      const origin = nearBlocksApiOrigin('mainnet')
      const listed = parseListedKeyActions(
        await readJson(
          `${origin}/v1/account/${encodeURIComponent(accountId)}/txns?page=1&per_page=${KEY_TRANSACTIONS_PER_PAGE}&order=desc`,
          { headers: { Accept: 'application/json' } },
          'NearBlocks'
        )
      )
      return {
        items: await Promise.all(
          listed.map(async entry => {
            let publicKey: string | undefined
            try {
              publicKey = readActionPublicKey(
                await readJson(
                  `${origin}/v3/txns/${encodeURIComponent(entry.hash)}`,
                  { headers: { Accept: 'application/json' } },
                  'NearBlocks'
                ),
                entry.action
              )
            } catch {
              publicKey = undefined
            }
            return mapKeyAction(entry, scope, chain.id, publicKey)
          })
        ),
        keyActionsFailed: false
      }
    } catch {
      return { items: [], keyActionsFailed: true }
    }
  }
  return Object.freeze({
    readAddressActivity: async (input: ReadNearAddressActivityInput) => {
      const accountId = readNearAccountId(input.address, 'FastNear activity account ID')
      const results = await Promise.all([
        readDirection(accountId, 'incoming'),
        readDirection(accountId, 'outgoing')
      ])
      const grouped = groupNearActivityLegs(dedupeLegs(results.flat())).map(group =>
        mapGroup(group, input.scope, accountId, chain.id)
      )
      const keyActions = await readKeyActions(accountId, input.scope)
      return Object.freeze({
        items: Object.freeze(
          [...grouped, ...keyActions.items].sort(
            (left, right) => right.createdAt - left.createdAt || left.id.localeCompare(right.id)
          )
        ),
        keyActionsFailed: keyActions.keyActionsFailed
      })
    }
  })
}
