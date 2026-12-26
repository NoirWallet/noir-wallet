import type { ConfidentialAssetSupport } from '@/services/swap/rhea/rhea-confidential-support'
import type { EvmAddressRole } from '@/core/accounts/evm-address-role'
import { assertRoutableAssetId } from '@/services/send/asset-route'

export type EvmSendRoute = 'onchain' | 'confidential' | 'pending'

export function createEvmSendIntentKey(input: {
  readonly contextKey: string
  readonly assetId: string
  readonly assetReference: string
  readonly decimals: number
  readonly route: EvmSendRoute
  readonly recipientRole: EvmAddressRole
  readonly recipient: string
  readonly amountRaw: string | null
}): string {
  return JSON.stringify(input)
}

export function resolveEvmSendAvailableRaw(
  balance:
    | {
        readonly availableRaw: string
        readonly mainRaw?: string
        readonly privateOnchainRaw?: string
      }
    | undefined,
  sourceMode: 'main' | 'private'
): string | null {
  if (!balance) return null
  return sourceMode === 'private' ? (balance.privateOnchainRaw ?? null) : (balance.mainRaw ?? null)
}

export function resolveEvmSendRoute(
  sourceMode: 'main' | 'private',
  support: ConfidentialAssetSupport,
  sendPrivately = false
): EvmSendRoute {
  if (sendPrivately) return support === 'unsupported' ? 'pending' : 'confidential'
  if (sourceMode === 'main') return 'onchain'
  return support === 'unsupported' ? 'onchain' : 'confidential'
}

export function getEvmSendRecipientError(
  sourceMode: 'main' | 'private',
  recipientRole: EvmAddressRole,
  sendPrivately = false,
  canMove = false
): string | null {
  if (sourceMode !== 'main' || recipientRole !== 'confidential' || sendPrivately) return null
  return canMove
    ? 'This is your Incognito address.'
    : 'Turn on Send privately to send to this Incognito address.'
}

export function getEvmSendPrivacyWarning(
  sourceMode: 'main' | 'private',
  recipientRole: EvmAddressRole
): string | null {
  if (sourceMode === 'private')
    return 'This is a direct on-chain transfer and may reveal a link between these addresses.'
  return recipientRole === 'public'
    ? null
    : 'This transfer may reveal a link between these addresses.'
}

function appendTransferAmount(
  query: URLSearchParams,
  amount: string | undefined,
  maximum = false
): void {
  if (amount === undefined) return
  if (!/^\d+(?:\.\d+)?$/.test(amount)) throw new Error('Invalid EVM transfer amount route')
  query.set('amount', amount)
  query.set('review', '1')
  if (maximum) query.set('maximum', '1')
}

export function buildAddToPrivateEvmPath(input: {
  readonly assetId: string
  readonly chainId: string
  readonly amount?: string
  readonly maximum?: boolean
}): string {
  assertRoutableAssetId(input.assetId)
  const chainMatch = /^eip155:([1-9][0-9]*)$/.exec(input.chainId)
  if (!chainMatch) throw new Error('Invalid EVM chain route')
  const query = new URLSearchParams({
    privateDestination: '1',
    balanceTransfer: '1',
    destinationChain: chainMatch[1],
    destinationAsset: input.assetId,
    source: input.assetId
  })
  appendTransferAmount(query, input.amount, input.maximum)
  return `/swap?${query.toString()}`
}
