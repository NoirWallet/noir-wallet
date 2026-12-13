import {
  assertExactKeys,
  readRecord,
  readSafeInteger
} from '@/core/keyring/domain/signing-summary-validation'

// One approval must not fan out into an unbounded set of token reads.
export const MAX_DISPLAYED_ERC20_METADATA = 8

const ADDRESS = /^0x[0-9a-fA-F]{40}$/
const CONTROL_CHARACTER = /[\u0000-\u001F\u007F-\u009F]/

export interface DisplayedErc20Metadata {
  readonly contractAddress: string
  readonly symbol: string
  readonly decimals: number
}

export function isDisplayedErc20Symbol(symbol: string): boolean {
  return symbol.length > 0 && symbol.length <= 32 && !CONTROL_CHARACTER.test(symbol)
}

export function parseDisplayedErc20MetadataList(value: unknown): readonly DisplayedErc20Metadata[] {
  if (!Array.isArray(value) || value.length > MAX_DISPLAYED_ERC20_METADATA) {
    throw new Error('Invalid display token metadata')
  }
  return Object.freeze(
    value.map(entry => {
      const record = readRecord(entry, 'Display token metadata')
      assertExactKeys(
        record,
        ['contractAddress', 'symbol', 'decimals'],
        [],
        'Display token metadata'
      )
      const contractAddress = record.contractAddress
      const symbol = record.symbol
      if (typeof contractAddress !== 'string' || !ADDRESS.test(contractAddress)) {
        throw new Error('Invalid display token metadata')
      }
      if (typeof symbol !== 'string' || !isDisplayedErc20Symbol(symbol)) {
        throw new Error('Invalid display token metadata')
      }
      return Object.freeze({
        contractAddress,
        symbol,
        decimals: readSafeInteger(record.decimals, 'Display token decimals', 255)
      })
    })
  )
}

export function readDisplayedErc20MetadataList(value: unknown): readonly DisplayedErc20Metadata[] {
  if (value === undefined) return []
  try {
    return parseDisplayedErc20MetadataList(value)
  } catch {
    return []
  }
}
