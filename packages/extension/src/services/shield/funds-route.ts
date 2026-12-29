import { parseZcashAddress } from '@/core/address-book/address-book'
import {
  getInitialProductChainDefinitions,
  getZcashChainId,
  parseAssetId
} from '@/core/chains/registry'
import type { Network } from '@/types'
import type { ShieldProvider } from '@/services/shield/provider-registry'
import type { ConfidentialFundingReview } from '@/services/shield'
import type { PrepareConfidentialFundingRequest } from './funding/client'
import {
  buildExternalShieldWithdrawRequest,
  buildOwnSolanaShieldWithdrawRequest,
  buildShieldTransferRequest
} from './transfer'

export type ShieldFundsDirection = 'shield' | 'unshield'

export interface ShieldFundsFormState {
  readonly reviewing: boolean
  readonly busy: boolean
  readonly fullHeight: boolean
}

export interface ShieldFundsFormProps {
  readonly direction: ShieldFundsDirection
  readonly assetId?: string | null
  readonly provider?: ShieldProvider | null
  readonly onBack?: () => void
  readonly onStateChange?: (state: ShieldFundsFormState) => void
}

export function resolveShieldFundsRoute(
  {
    direction,
    provider,
    assetId
  }: Pick<ShieldFundsFormProps, 'direction' | 'provider' | 'assetId'>,
  network: Network
) {
  if (direction === 'shield' && provider !== 'zcash-shield' && assetId) {
    let chainId
    try {
      chainId = parseAssetId(assetId).chainId
    } catch {
      return { kind: 'standard' } as const
    }
    const chain = getInitialProductChainDefinitions(network).find(entry => entry.id === chainId)
    if (chain?.family === 'solana') return { kind: 'self-funded-deposit', assetId } as const
  }
  return { kind: 'standard' } as const
}

export function fixedShieldFundsDomains(direction: ShieldFundsDirection) {
  return direction === 'shield'
    ? ({ from: 'public', to: 'shield' } as const)
    : ({ from: 'shield', to: 'public' } as const)
}

export function selectShieldFundsAsset(input: {
  readonly direction?: ShieldFundsDirection
  readonly selectedAssetId: string | null
  readonly preferredProvider: ShieldProvider | null
  readonly defaultAssetId: string | null
  readonly zcashAssetId: string
  readonly nativeAvailable: boolean
  readonly nativeFunded: boolean
  readonly confidentialZecFunded: boolean
}): { assetId: string | null; provider: ShieldProvider | null } {
  if (!input.direction) return { assetId: null, provider: null }
  const fundedNative = input.nativeAvailable && input.nativeFunded
  const defaultZec =
    input.nativeAvailable || input.confidentialZecFunded ? input.zcashAssetId : null
  const assetId =
    input.selectedAssetId ??
    (fundedNative ? input.zcashAssetId : (input.defaultAssetId ?? defaultZec))
  if (!assetId) return { assetId: null, provider: null }
  if (assetId !== input.zcashAssetId) return { assetId, provider: 'near-confidential' }
  const nativePreferred =
    input.nativeAvailable &&
    (input.direction === 'shield' || fundedNative || !input.confidentialZecFunded)
  return {
    assetId,
    provider: input.preferredProvider ?? (nativePreferred ? 'zcash-shield' : 'near-confidential')
  }
}

export function shieldFundsPath(
  direction: ShieldFundsDirection,
  assetId: string,
  provider: ShieldProvider
): string {
  return `/${direction}?${new URLSearchParams({ assetId, provider })}`
}

export function buildFixedShieldFundsRequest(
  input: Omit<
    Parameters<typeof buildShieldTransferRequest>[0],
    'from' | 'to' | 'method' | 'destination'
  > & {
    readonly direction: ShieldFundsDirection
    readonly ownTransparentAddress?: string
    readonly ownSolanaAddress?: string
    readonly accountDomain?: 'public' | 'private'
  }
) {
  const {
    direction,
    ownTransparentAddress,
    ownSolanaAddress,
    accountDomain = 'public',
    ...transfer
  } = input
  if (direction === 'unshield' && transfer.chain.chain.family === 'solana') {
    if (accountDomain !== 'public' || !ownSolanaAddress)
      throw new Error('Unshield requires a Solana address from this account')
    return buildOwnSolanaShieldWithdrawRequest({
      network: transfer.network,
      keyDomainId: transfer.keyDomainId,
      accountId: transfer.accountId,
      amountRaw: transfer.amountRaw,
      ownSolanaAddress,
      holding: { asset: transfer.asset, chain: transfer.chain, managed: transfer.managed },
      slippageBps: transfer.slippageBps,
      ...(transfer.dedupKey ? { dedupKey: transfer.dedupKey } : {})
    })
  }
  if (direction === 'unshield' && transfer.chain.chain.id === getZcashChainId(transfer.network)) {
    if (
      accountDomain !== 'public' ||
      !ownTransparentAddress ||
      !parseZcashAddress(ownTransparentAddress, transfer.network).scheme.startsWith(
        'zcash-transparent-'
      )
    )
      throw new Error('Unshield requires a transparent address from this account')
    const holding = { asset: transfer.asset, chain: transfer.chain, managed: transfer.managed }
    return Object.freeze({
      ...buildExternalShieldWithdrawRequest({
        ...transfer,
        source: holding,
        destination: holding,
        recipient: ownTransparentAddress
      }),
      purpose: 'move' as const,
      ...(transfer.dedupKey ? { dedupKey: transfer.dedupKey } : {})
    })
  }
  return buildShieldTransferRequest({
    ...transfer,
    ...(direction === 'shield'
      ? { from: accountDomain, to: 'shield' }
      : { from: 'shield', to: accountDomain }),
    destination: undefined,
    method: 'directly'
  })
}

export function buildShieldMoveRequest(
  input: Omit<Parameters<typeof buildShieldTransferRequest>[0], 'dedupKey'> & {
    readonly fixedDirection?: ShieldFundsDirection
    readonly ownTransparentAddress?: string
    readonly ownSolanaAddress?: string
  },
  mode:
    | { readonly kind: 'review'; readonly dedupKey: string }
    | { readonly kind: 'station-preview' }
): PrepareConfidentialFundingRequest {
  const { fixedDirection, ownTransparentAddress, ownSolanaAddress, destination, ...route } = input
  const request = {
    ...route,
    feeSelection:
      mode.kind === 'review' && route.from === 'shield' ? undefined : route.feeSelection,
    ...(mode.kind === 'review' ? { dedupKey: mode.dedupKey } : {})
  }
  return fixedDirection
    ? buildFixedShieldFundsRequest({
        ...request,
        direction: fixedDirection,
        accountDomain:
          (fixedDirection === 'shield' ? route.from : route.to) === 'private'
            ? 'private'
            : 'public',
        ownTransparentAddress,
        ownSolanaAddress
      })
    : buildShieldTransferRequest({
        ...request,
        ...(mode.kind === 'review' && route.from === 'shield' && destination ? { destination } : {})
      })
}

export function matchesFixedShieldFundsRecipient(
  review: ConfidentialFundingReview,
  request: PrepareConfidentialFundingRequest,
  ownAccountAddress: string
) {
  if (!ownAccountAddress) return false
  // Zcash and Solana withdrawals name the account's own address, whose encoding is case-sensitive.
  if (request.externalRecipient !== undefined) {
    return (
      request.externalRecipient === ownAccountAddress &&
      review.purpose === request.purpose &&
      review.externalRecipient === ownAccountAddress &&
      review.destinationAddress === ownAccountAddress
    )
  }
  const accountAddress =
    request.operation === 'deposit' ? review.sourceAddress : review.destinationAddress
  return accountAddress.toLowerCase() === ownAccountAddress.toLowerCase()
}
