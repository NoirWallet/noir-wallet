import type {
  BitcoinAddressObservation,
  BitcoinSupportedAddressType,
  BitcoinUtxo
} from './discovery'

type Outpoint = Pick<BitcoinUtxo, 'transactionId' | 'outputIndex'>

export function outpointKey({ transactionId, outputIndex }: Outpoint): string {
  return `${transactionId}:${outputIndex}`
}

export function reservedBitcoinOutpoints(
  reservations: readonly { readonly outpoints: readonly Outpoint[] }[]
) {
  return new Set(reservations.flatMap(reservation => reservation.outpoints.map(outpointKey)))
}

export function calculateBitcoinBalances(
  observations: readonly BitcoinAddressObservation[],
  unavailable: ReadonlySet<string>
) {
  const seen = new Set<string>()
  let confirmed = 0n
  let available = 0n
  let pending = 0n
  const entries = observations.map(observation => {
    let addressConfirmed = 0n
    let addressAvailable = 0n
    let addressPending = 0n
    for (const utxo of observation.utxos) {
      const key = outpointKey(utxo)
      if (seen.has(key)) throw new Error('Bitcoin balance contains a duplicate outpoint')
      seen.add(key)
      const value = BigInt(utxo.valueRaw)
      if (utxo.status.confirmed) {
        addressConfirmed += value
        if (!unavailable.has(key)) addressAvailable += value
      } else addressPending += value
    }
    confirmed += addressConfirmed
    available += addressAvailable
    pending += addressPending
    return {
      observation,
      confirmedRaw: addressConfirmed.toString(),
      availableRaw: addressAvailable.toString(),
      pendingRaw: addressPending.toString()
    }
  })
  return { confirmed, available, pending, entries }
}

export interface BitcoinDerivedAddressBalance {
  readonly value: string
  readonly addressType: BitcoinSupportedAddressType
  readonly addressScheme:
    | 'bitcoin-p2pkh'
    | 'bitcoin-p2sh-p2wpkh'
    | 'bitcoin-p2wpkh'
    | 'bitcoin-p2tr'
  readonly change: boolean
  readonly addressIndex: number
  readonly derivationPath: string
  readonly used: boolean
  readonly confirmedRaw: string
  readonly availableRaw: string
  readonly pendingRaw: string
  readonly utxoCount: number
}

export interface BitcoinAddressBalanceCatalog {
  readonly walletId: string
  readonly accountId: string
  readonly accountIndex: number
  readonly accountDerivationPath: string
  readonly chainId: string
  readonly updatedAt: number
  readonly activeAddressType: BitcoinSupportedAddressType
  readonly confirmedRaw: string
  readonly availableRaw: string
  readonly pendingRaw: string
  readonly addresses: readonly BitcoinDerivedAddressBalance[]
}
