import { bech32m } from '@scure/base'
import bs58check from 'bs58check'
import type { FundingSource, Network } from '../../types/wallet'

export const TEX_TRANSPARENT_ONLY_MESSAGE = 'This TEX address only accepts transparent ZEC.'

export function parseZcashAddress(
  value: unknown,
  network: Network
): Readonly<{ address: string; scheme: string }> {
  if (typeof value !== 'string' || value.trim() !== value) {
    throw new Error('Invalid Zcash address')
  }
  const patterns: ReadonlyArray<readonly [string, RegExp]> =
    network === 'mainnet'
      ? [
          ['zcash-transparent-p2pkh', /^t1[a-km-zA-HJ-NP-Z1-9]{33}$/],
          ['zcash-transparent-p2sh', /^t3[a-km-zA-HJ-NP-Z1-9]{33}$/],
          ['zcash-full-unified', /^u1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{50,}$/],
          ['zcash-sapling', /^zs[a-km-zA-HJ-NP-Z1-9]{76}$/]
        ]
      : [
          ['zcash-transparent-p2pkh', /^tm[a-km-zA-HJ-NP-Z1-9]{33}$/],
          ['zcash-transparent-p2sh', /^t2[a-km-zA-HJ-NP-Z1-9]{33}$/],
          ['zcash-full-unified', /^utest1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{50,}$/],
          ['zcash-sapling', /^ztestsapling[a-km-zA-HJ-NP-Z1-9]{60,}$/]
        ]
  const match = patterns.find(([, pattern]) => pattern.test(value))
  if (!match) throw new Error('Invalid Zcash address')
  return { address: value, scheme: match[0] }
}

export function hasZcashTexPrefix(address: string): boolean {
  return /^(?:tex|textest)1/i.test(address)
}

function decodeZcashTexAddress(address: string, network: Network): Uint8Array {
  const expectedPrefix = network === 'mainnet' ? 'tex' : 'textest'
  if (address.length !== expectedPrefix.length + 39) throw new Error('Invalid Zcash TEX address.')
  const { prefix, bytes } = bech32m.decodeToBytes(address)
  if (prefix !== expectedPrefix || bytes.length !== 20)
    throw new Error('Invalid Zcash TEX address.')
  return bytes
}

export function parseZcashTransferAddress(address: string, network: Network): string {
  if (!hasZcashTexPrefix(address)) return parseZcashAddress(address, network).address
  decodeZcashTexAddress(address, network)
  return address
}

function assertZcashTransferFunding(
  address: string,
  fundingSource: FundingSource | undefined,
  memo?: string
): void {
  if (!hasZcashTexPrefix(address)) return
  if (fundingSource !== 'transparent') throw new Error(TEX_TRANSPARENT_ONLY_MESSAGE)
  if (memo) throw new Error('TEX addresses cannot receive a memo.')
}

export function resolveZcashTransferFundingSource(
  address: string,
  requested: unknown
): FundingSource {
  if (requested !== undefined && requested !== 'shielded' && requested !== 'transparent') {
    throw new Error('Invalid params: "fundingSource" must be "shielded" or "transparent"')
  }
  const source = requested ?? (hasZcashTexPrefix(address) ? 'transparent' : 'shielded')
  assertZcashTransferFunding(address, source)
  return source
}

export function zcashTransferOutputAddress(
  address: string,
  network: Network,
  fundingSource: FundingSource | undefined,
  memo?: string
): string {
  if (!hasZcashTexPrefix(address)) return address
  const hash = decodeZcashTexAddress(address, network)
  assertZcashTransferFunding(address, fundingSource, memo)
  const version = network === 'mainnet' ? [0x1c, 0xb8] : [0x1d, 0x25]
  return bs58check.encode(Uint8Array.from([...version, ...hash]))
}
