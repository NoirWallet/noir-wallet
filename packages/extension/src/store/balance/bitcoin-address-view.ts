import type { AccountId } from '@/core/accounts/domain'
import type { BitcoinSupportedAddressType } from '@/core/chains/bitcoin'
import type { KeyDomainId } from '@/core/keyring/domain'

export const BITCOIN_ADDRESS_SCHEMES = {
  p2pkh: 'bitcoin-p2pkh',
  'p2sh-p2wpkh': 'bitcoin-p2sh-p2wpkh',
  p2wpkh: 'bitcoin-p2wpkh',
  p2tr: 'bitcoin-p2tr'
} as const
export const BITCOIN_ACCOUNT_TYPE_ORDER = Object.freeze([
  'p2wpkh',
  'p2sh-p2wpkh',
  'p2tr',
  'p2pkh'
] as const satisfies readonly BitcoinSupportedAddressType[])
export const BITCOIN_ACCOUNT_TYPE_LABELS: Readonly<Record<BitcoinSupportedAddressType, string>> =
  Object.freeze({
    p2wpkh: 'Native SegWit',
    'p2sh-p2wpkh': 'Nested SegWit',
    p2tr: 'Taproot',
    p2pkh: 'Legacy'
  })

export interface BitcoinDerivedAddressBalanceView {
  readonly value: string
  readonly addressType: BitcoinSupportedAddressType
  readonly addressScheme: (typeof BITCOIN_ADDRESS_SCHEMES)[BitcoinSupportedAddressType]
  readonly change: boolean
  readonly addressIndex: number
  readonly derivationPath: string
  readonly used: boolean
  readonly confirmedRaw: string
  readonly availableRaw: string
  readonly pendingRaw: string
  readonly utxoCount: number
}

export interface BitcoinAddressBalanceCatalogView {
  readonly walletId: KeyDomainId
  readonly accountId: AccountId
  readonly accountIndex: number
  readonly accountDerivationPath: string
  readonly chainId: string
  readonly updatedAt: number
  readonly activeAddressType: BitcoinSupportedAddressType
  readonly confirmedRaw: string
  readonly availableRaw: string
  readonly pendingRaw: string
  readonly addresses: readonly BitcoinDerivedAddressBalanceView[]
}
