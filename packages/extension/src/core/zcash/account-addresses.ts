import type { AccountAddresses, FundingSource, Network, WalletItem } from '@/types'
import type { WasmUnifiedAddresses } from '@/core/worker/types'
import { MAX_ZCASH_ACCOUNT_INDEX } from '@/lib/zcash-derivation'
import { isFundingSource, normalizeZcashTransparentRecipient } from './address'

export function getBonsaiReceiveAddress(
  wallet: WalletItem | undefined,
  accountId: string | null,
  network: Network
) {
  if (!wallet || wallet.privateKeyScope || (wallet.keySource ?? 'software') !== 'software') return
  return wallet.accounts.find(account => account.id === accountId)?.networkAddresses?.[network]
    ?.bonsai
}

export interface ZcashReceiverLookup {
  ownsBonsaiReceiver(input: { walletId: string; accountId: string; address: string }): boolean
}

export function zcashAccountOwnership(
  account: { walletId: string; accountId: string },
  addresses: readonly { value: string; scheme?: string }[] = [],
  lookup?: ZcashReceiverLookup
) {
  const owns = (value: string | undefined, scheme: string) =>
    addresses.some(address => address.value === value && address.scheme === scheme)
  const ownsShielded = (value: string | undefined) => owns(value, 'zcash-shielded-unified')
  const ownsLegacy = (value: string) => owns(value, 'zcash-transparent-p2pkh')
  const ownsReceiver = (address: string) =>
    lookup?.ownsBonsaiReceiver({
      walletId: account.walletId,
      accountId: account.accountId,
      address
    }) === true
  return {
    ownsShielded,
    ownsAddress: (value: string) => ownsLegacy(value) || ownsShielded(value) || ownsReceiver(value),
    ownsRefundAddress(source: FundingSource = 'transparent', sender: string) {
      if (source === 'bonsai') return ownsReceiver(sender)
      return (
        ownsLegacy(sender) &&
        (source !== 'shielded' ||
          addresses.some(address => address.scheme === 'zcash-shielded-unified'))
      )
    },
    acceptsPublicRecipient: (value: string, network: Network) =>
      normalizeZcashTransparentRecipient(value, network) === value || ownsReceiver(value)
  }
}

export function assertZcashDepositSource(
  transfer: { fundingSource?: FundingSource; from?: string },
  quotedSource: FundingSource | undefined,
  sender: string
) {
  const { fundingSource, from } = transfer
  if (
    (fundingSource !== undefined && !isFundingSource(fundingSource)) ||
    ((quotedSource !== undefined || fundingSource === 'bonsai') && fundingSource !== quotedSource)
  ) {
    throw new Error('Swap funding source has changed. Get a new quote.')
  }
  if (quotedSource === 'bonsai' && from !== sender) {
    throw new Error('RHEA Swap transfer source address does not match its prepared quote')
  }
}

function validTransparentIndex(index: unknown): index is number {
  return (
    typeof index === 'number' &&
    Number.isSafeInteger(index) &&
    index >= 0 &&
    index <= MAX_ZCASH_ACCOUNT_INDEX
  )
}

export function mapWasmShieldedAddresses(
  addresses: WasmUnifiedAddresses
): Pick<AccountAddresses, 'shielded' | 'fullUnified'> {
  return { shielded: addresses.unified, fullUnified: addresses.full_unified }
}

export function mapWasmAccountAddresses(addresses: WasmUnifiedAddresses): AccountAddresses {
  return {
    transparent: addresses.transparent ?? '',
    ...mapWasmShieldedAddresses(addresses),
    ...(addresses.bonsai ? { bonsai: addresses.bonsai } : {}),
    ...(addresses.transparent && validTransparentIndex(addresses.address_index)
      ? { transparentAddressIndex: addresses.address_index }
      : {})
  }
}

export function mergeAccountAddresses(
  stored: AccountAddresses,
  derived: AccountAddresses
): AccountAddresses {
  const bonsai = derived.bonsai || stored.bonsai
  const index =
    derived.transparentAddressIndex ??
    (stored.transparent === derived.transparent ? stored.transparentAddressIndex : undefined)
  return {
    transparent: derived.transparent,
    shielded: stored.shielded || derived.shielded,
    fullUnified: stored.fullUnified || derived.fullUnified,
    ...(bonsai ? { bonsai } : {}),
    ...(derived.transparent && validTransparentIndex(index)
      ? { transparentAddressIndex: index }
      : {})
  }
}
