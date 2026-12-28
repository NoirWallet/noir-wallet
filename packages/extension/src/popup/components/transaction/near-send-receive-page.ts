import { parseNearAccountId } from '@/core/chains/near'
import {
  nearDirectQuoteAsset,
  nearQuoteCatalogProtocolAssetId
} from '@/core/chains/near/near-incognito-move'
import { decodeNearContractId } from '@/core/chains/near/near-portfolio-assets'
import { resolveNearAddressRole } from '@/core/accounts/near-address-role'
import { resolveEffectiveAccountNetworks } from '@/popup/lib/effective-active-account'
import type { AccountNetworksView } from '@/services/account/account-networks-client'
import {
  buildNearPrivateSendRouteInput,
  describeNearPrivateSendRoute,
  type NearPrivateSendAccount,
  type NearPrivateSendKeySource,
  type NearPrivateSendRoute,
  type NearPrivateSendRouteInput,
  type NearPrivateSendSource
} from '@/services/send/near-send-routing'

export const NEAR_PRIVATE_SEND_TOGGLE_MESSAGE =
  'Turn on Send privately to send to this Incognito address.'

export type NearSendPageDecision =
  | Readonly<{ action: 'public' }>
  | Readonly<{ action: 'private'; route: NearPrivateSendRoute }>
  | Readonly<{ action: 'stopped'; message: string }>

function canonicalAccountId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try {
    const accountId = parseNearAccountId(value)
    return accountId === value ? accountId : null
  } catch {
    return null
  }
}

export function isNearPrivateSendAsset(
  asset: {
    readonly id: string
    readonly chainId: string
    readonly kind: string
    readonly reference?: string
    readonly catalogProtocolAssetId?: string | null
  },
  catalogProtocolAssetIds: readonly string[] = []
): boolean {
  const contractId = asset.reference ? decodeNearContractId(asset.reference) : ''
  return (
    nearDirectQuoteAsset({
      ...asset,
      catalogProtocolAssetId:
        asset.catalogProtocolAssetId ??
        (contractId ? nearQuoteCatalogProtocolAssetId(contractId, catalogProtocolAssetIds) : null)
    }) !== null
  )
}

export function readNearSendAccount(input: {
  readonly accountIndex: number
  readonly walletKind: 'software' | 'private-key' | 'hardware'
  readonly mainAccountId: unknown
  readonly persistedPeaAccountId?: unknown
}): NearPrivateSendAccount | null {
  if (!Number.isSafeInteger(input.accountIndex) || input.accountIndex < 0) return null
  const mainAccountId = canonicalAccountId(input.mainAccountId)
  if (mainAccountId === null) return null
  const keySource: NearPrivateSendKeySource =
    input.walletKind === 'hardware'
      ? 'hardware'
      : input.walletKind === 'private-key'
        ? 'imported'
        : 'software'
  return Object.freeze({
    accountIndex: input.accountIndex,
    keySource,
    mainAccountId,
    peaImplicitAccountId:
      typeof input.persistedPeaAccountId === 'string' ? input.persistedPeaAccountId : null
  })
}

export function selectNearSendCatalogAccount(input: {
  readonly accounts: readonly AccountNetworksView[]
  readonly walletId: string | null
  readonly accountId: string | null
  readonly chainId: string
}): NearPrivateSendAccount | null {
  const entry = resolveEffectiveAccountNetworks(input.accounts, input.walletId, input.accountId)
  const network = entry?.networks.find(
    candidate => candidate.chain.id === input.chainId && candidate.chain.family === 'near'
  )
  if (!entry || !network) return null
  return readNearSendAccount({
    accountIndex: entry.accountIndex,
    walletKind: entry.walletSource.kind,
    mainAccountId:
      network.addresses.find(address => address.preferredForReceive)?.value ??
      network.addresses[0]?.value,
    persistedPeaAccountId: network.privateExecutionAddress
  })
}

/**
 * A private or Incognito send that cannot be funded stays stopped.
 * It does not become a public transfer, including Main to this account's PEA.
 * The recipient role comes only from resolveNearAddressRole.
 */
export function decideNearSendPage(input: {
  readonly sendPrivately: boolean
  readonly source: NearPrivateSendSource
  readonly route: NearPrivateSendRouteInput
}): NearSendPageDecision {
  if (input.source !== 'main' && input.source !== 'incognito') {
    return Object.freeze({
      action: 'stopped',
      message: 'The private transfer could not be prepared.'
    })
  }
  const account = input.route.account
  const role = resolveNearAddressRole(input.route.recipient, {
    mainAccountId: account.mainAccountId,
    peaImplicitAccountId: account.peaImplicitAccountId
  })
  const privateRequired =
    input.source === 'incognito' || input.sendPrivately || role === 'incognito'
  if (!privateRequired) return Object.freeze({ action: 'public' })
  const described = describeNearPrivateSendRoute(input.route)
  if (!described.ok) return Object.freeze({ action: 'stopped', message: described.message })
  if (!input.sendPrivately && input.source === 'main' && role === 'incognito') {
    return Object.freeze({ action: 'stopped', message: NEAR_PRIVATE_SEND_TOGGLE_MESSAGE })
  }
  return Object.freeze({ action: 'private', route: described })
}

const IMPLICIT_NEAR_ACCOUNT = /^[0-9a-f]{64}$/

/**
 * Public preparation must not run while a private route is required.
 * A 64-hex recipient stays blocked until this account's PEA is known.
 * localIncognito covers another local account's PEA, which this account's
 * own role treats as external. The private route description supplies the
 * same mainnet and asset failures used for this account's PEA.
 */
export function guardNearPublicPrepare(input: {
  readonly recipient: string
  readonly amountRaw: string
  readonly chainId: string
  readonly assetId: string
  readonly accountStatus: 'loading' | 'ready' | 'error'
  readonly account: NearPrivateSendAccount | null
  readonly now: number
  readonly localIncognito?: boolean
}): string | null {
  const implicit = IMPLICIT_NEAR_ACCOUNT.test(input.recipient)
  if (input.accountStatus === 'loading') return implicit ? 'Loading account...' : null
  if (input.accountStatus !== 'ready' || input.account === null) {
    return implicit ? 'Unable to load account.' : null
  }
  const route = buildNearPrivateSendRouteInput({
    chainId: input.chainId,
    source: 'main',
    assetId: input.assetId,
    amountRaw: input.amountRaw,
    recipient: input.recipient,
    account: input.account,
    now: input.now
  })
  if (route === null) return 'The private transfer could not be prepared.'
  const decision = decideNearSendPage({ sendPrivately: false, source: 'main', route })
  if (decision.action === 'public' && input.localIncognito) {
    const described = describeNearPrivateSendRoute(route)
    return described.ok ? NEAR_PRIVATE_SEND_TOGGLE_MESSAGE : described.message
  }
  if (decision.action === 'public') return null
  return decision.action === 'stopped'
    ? decision.message
    : 'The private transfer could not be prepared.'
}
