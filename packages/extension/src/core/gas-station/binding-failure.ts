const GAS_STATION_BINDING_FAILURE_CODES = [
  'account-changed',
  'near-account-inactive',
  'near-key-unavailable',
  'near-rpc-unavailable',
  'service-unavailable',
  'service-rejected',
  'unverified',
  'unavailable'
] as const

/** Safe to send to extension pages: a code never carries addresses, keys, or upstream error text. */
export type GasStationBindingFailureCode = (typeof GAS_STATION_BINDING_FAILURE_CODES)[number]

/** A failure whose cause is known where it is thrown. */
export class GasStationBindingFailure extends Error {
  constructor(
    readonly code: GasStationBindingFailureCode,
    message: string
  ) {
    super(message)
    this.name = 'GasStationBindingFailure'
  }
}

export function parseGasStationBindingFailureCode(value: unknown): GasStationBindingFailureCode {
  return GAS_STATION_BINDING_FAILURE_CODES.find(code => code === value) ?? 'unavailable'
}
