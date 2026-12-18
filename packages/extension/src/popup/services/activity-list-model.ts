import {
  getActivityAssetEffects,
  isActivityReceive,
  type ActivityItem,
  type ActivityReadModel,
  type ActivitySegment
} from '@/core/activity'
import { normalizeHexHash } from '@/core/activity/activity-read-model'
import { english, type Translator } from '@/i18n/translator'
import type { WalletLocale } from '@/i18n/locale'
import { getZcashChainId, parseAssetId } from '@/core/chains/registry'
import { resolveActivityChainId } from '@/core/activity/activity-chain'
import {
  activityAddressKey,
  getActivityBalanceDomains,
  getConfidentialProtocolReceipts
} from './activity-balance-route'
import { isActivityTransactionHash } from './activity-transaction-references'
import { getDirectSwapOrigin } from './multichain-activity-presentation'

const ZCASH_CHAIN_IDS = new Set([getZcashChainId('mainnet'), getZcashChainId('testnet')])

export const activityStatusLabels = {
  all: 'activity.all',
  pending: 'activity.pending',
  completed: 'activity.completed',
  failed: 'activity.failed',
  cancelled: 'send.cancelled'
} as const

export type ActivityStatusFilter = keyof typeof activityStatusLabels

const recentActivity = new Map<string, ActivityReadModel>()

export function readActivitySnapshot(key: string): ActivityReadModel | null {
  return recentActivity.get(key) ?? null
}

export function rememberActivitySnapshot(key: string, model: ActivityReadModel) {
  const { zcashDiscoveryTxids: _discoveries, ...snapshot } = model
  recentActivity.delete(key)
  recentActivity.set(key, {
    ...snapshot,
    items: snapshot.items.filter(item => !item.provisional)
  })
  if (recentActivity.size > 8) {
    const oldest = recentActivity.keys().next()
    if (!oldest.done) recentActivity.delete(oldest.value)
  }
}

function getActivityFilterStatus(item: ActivityItem): Exclude<ActivityStatusFilter, 'all'> {
  if (item.reconfirming) return 'pending'
  if (item.status === 'final') return 'completed'
  if (item.status !== 'failed') return 'pending'
  return item.failureCode === 'cancelled' || item.failureCode === 'user-rejected'
    ? 'cancelled'
    : 'failed'
}

export function isActivityModelForScope(
  model: ActivityReadModel | null | undefined,
  walletId: string | null,
  accountId: string | null
): model is ActivityReadModel {
  return Boolean(
    walletId &&
    accountId &&
    model?.scope.keyDomainId === walletId &&
    model.scope.accountId === accountId
  )
}

export function resolveAvailableActivityChainSelection(
  availableChainIds: readonly string[],
  persistedSelection: readonly string[] | null | undefined
): readonly string[] {
  if (!persistedSelection) return availableChainIds
  const availableChainIdSet = new Set(availableChainIds)
  const availableSelection = persistedSelection.filter(chainId => availableChainIdSet.has(chainId))
  return availableSelection.length === 1 ? availableSelection : availableChainIds
}

function swapOutputKey(item: ActivityItem, segment: ActivitySegment, assetId: string) {
  const hash = segment.evidence?.transactionHash
  if (
    segment.target.kind !== 'onchain' ||
    !hash ||
    !isActivityTransactionHash(hash, segment.target.chainId) ||
    !assetId.startsWith(`${segment.target.chainId}/`) ||
    segment.evidence?.replacementTransactionHash ||
    segment.reconfirming ||
    segment.status === 'failed'
  )
    return undefined
  return JSON.stringify([
    item.scope.keyDomainId,
    item.scope.accountId,
    item.accountMode,
    assetId,
    normalizeHexHash(segment.target.chainId, hash)
  ])
}

function sameChainSwapOutputs(items: readonly ActivityItem[]) {
  const outputs = new Map<string, ActivityItem>()
  for (const item of items) {
    if (
      item.kind !== 'swap' ||
      item.source !== 'wallet-v2' ||
      item.status === 'failed' ||
      item.reconfirming
    )
      continue
    const { primaryAmount, counterAmount, protocol, shield } = item.snapshot ?? {}
    if (
      !primaryAmount ||
      !counterAmount ||
      shield ||
      primaryAmount.assetId === counterAmount.assetId
    )
      continue
    const chainId = parseAssetId(primaryAmount.assetId).chainId
    if (
      !counterAmount.assetId.startsWith(`${chainId}/`) ||
      item.segments.some(
        segment => segment.target.kind === 'onchain' && segment.target.chainId !== chainId
      ) ||
      protocol?.userAction === 'transfer' ||
      (protocol?.provider === 'rhea-cross-chain-dex' && protocol.isCrossChain) ||
      (protocol &&
        (protocol.origin.assetId !== primaryAmount.assetId ||
          protocol.destination.assetId !== counterAmount.assetId))
    )
      continue
    const destination = item.segments.find(
      segment => segment.role === 'destination' && segment.evidence?.transactionHash
    )
    const settlement =
      destination ??
      (protocol
        ? getDirectSwapOrigin(item)
        : item.segments.length === 1 && item.segments[0].role === 'origin'
          ? item.segments[0]
          : undefined)
    if (!settlement) continue
    const key = swapOutputKey(item, settlement, counterAmount.assetId)
    if (key) outputs.set(key, item)
  }
  return outputs
}

function isSwapOutputReceipt(item: ActivityItem, outputs: ReadonlyMap<string, ActivityItem>) {
  if (
    item.source !== 'rpc' ||
    !isActivityReceive(item) ||
    item.status === 'failed' ||
    item.reconfirming
  )
    return false
  const { primaryAmount, direction, recipient, sender } = item.snapshot ?? {}
  const [origin] = item.segments
  if (
    !primaryAmount ||
    direction !== 'incoming' ||
    item.segments.length !== 1 ||
    origin.role !== 'origin'
  )
    return false
  const key = swapOutputKey(item, origin, primaryAmount.assetId)
  const swap = key && outputs.get(key)
  if (!swap) return false
  if (!recipient) return true
  const address = activityAddressKey(recipient.chainId, recipient.address)
  if (sender && activityAddressKey(sender.chainId, sender.address) === address) return false
  const destination = swap.snapshot?.protocol?.destination
  if (destination) return activityAddressKey(destination.chainId, destination.recipient) === address
  const expected = swap.snapshot?.recipient
  return !expected || activityAddressKey(expected.chainId, expected.address) === address
}

export function filterActivityItems(input: {
  readonly items: readonly ActivityItem[]
  readonly selectedChainIds: readonly string[]
  readonly assetId?: string
  readonly domain?: 'public' | 'private' | 'shield'
  readonly status?: ActivityStatusFilter
  readonly accountMode?: 'main' | 'private'
  readonly confidentialIntentsOnly?: boolean
  readonly includeAllConfidentialChains?: boolean
  readonly shieldProvider?: 'near-confidential' | 'zcash-shield'
}): readonly ActivityItem[] {
  const selectedChainIdSet = new Set(input.selectedChainIds)
  let requestedAssetChainId: string | undefined
  if (input.assetId) {
    try {
      requestedAssetChainId = parseAssetId(input.assetId).chainId
    } catch {
      return []
    }
  }
  const domain =
    input.domain ??
    (input.shieldProvider || input.confidentialIntentsOnly || input.accountMode === undefined
      ? undefined
      : input.accountMode === 'private'
        ? 'private'
        : 'public')
  const protocolReceipts = domain === 'shield' ? getConfidentialProtocolReceipts(input.items) : []
  const items = protocolReceipts.length ? input.items.concat(protocolReceipts) : input.items
  const swapOutputs = sameChainSwapOutputs(input.items)
  const visible = items.filter(item => {
    if (swapOutputs.size && isSwapOutputReceipt(item, swapOutputs)) return false
    if (domain && !getActivityBalanceDomains(item).includes(domain)) return false
    if (input.status && input.status !== 'all' && getActivityFilterStatus(item) !== input.status) {
      return false
    }
    const primaryAssetId = item.snapshot?.primaryAmount?.assetId
    const counterAssetId = item.snapshot?.counterAmount?.assetId
    const originMatchesAsset =
      !input.assetId ||
      primaryAssetId === input.assetId ||
      counterAssetId === input.assetId ||
      getActivityAssetEffects(item)?.changes.some(change => change.assetId === input.assetId)
    const chainId =
      requestedAssetChainId && originMatchesAsset
        ? requestedAssetChainId
        : resolveActivityChainId(item)
    const hasConfidentialIntentsSegment = item.segments.some(
      segment =>
        segment.target.kind === 'protocol' && segment.target.provider === 'Confidential Intents'
    )
    const providerMatches =
      input.shieldProvider === undefined ||
      (input.shieldProvider === 'near-confidential'
        ? hasConfidentialIntentsSegment
        : !hasConfidentialIntentsSegment &&
          (item.source === 'zcash-v1' ||
            item.segments.some(
              segment =>
                segment.target.kind === 'onchain' && ZCASH_CHAIN_IDS.has(segment.target.chainId)
            )))
    return (
      providerMatches &&
      (!input.confidentialIntentsOnly || hasConfidentialIntentsSegment) &&
      chainId !== undefined &&
      (input.confidentialIntentsOnly ||
        (input.includeAllConfidentialChains &&
          domain === 'shield' &&
          hasConfidentialIntentsSegment) ||
        (input.shieldProvider === 'zcash-shield'
          ? ZCASH_CHAIN_IDS.has(chainId)
          : selectedChainIdSet.has(chainId))) &&
      originMatchesAsset
    )
  })
  if (protocolReceipts.length) visible.sort((left, right) => right.createdAt - left.createdAt)
  return visible
}

function activityDateLabel(
  timestamp: number,
  now: number,
  t: Translator,
  locale: WalletLocale
): string {
  const value = new Date(timestamp)
  const today = new Date(now)
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  const key = value.toDateString()
  if (key === today.toDateString()) return t('activity.today')
  if (key === yesterday.toDateString()) return t('activity.yesterday')
  return value.toLocaleDateString(locale, {
    month: 'short',
    day: 'numeric',
    ...(value.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' })
  })
}

export function groupActivityItemsByDate(
  items: readonly ActivityItem[],
  now = Date.now(),
  { t, locale }: { t: Translator; locale: WalletLocale } = { t: english, locale: 'en' }
): readonly (readonly [string, readonly ActivityItem[]])[] {
  const groups = new Map<string, ActivityItem[]>()
  for (const item of items) {
    const label = activityDateLabel(item.createdAt, now, t, locale)
    const existing = groups.get(label)
    if (existing) existing.push(item)
    else groups.set(label, [item])
  }
  return Array.from(groups.entries())
}
