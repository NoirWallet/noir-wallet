/**
 * Checks that a reward address is a Zcash mainnet unified address (u1…, Bech32m). Only the encoding
 * and its checksum are checked, which catches typos and cut-off pastes; the receivers inside the
 * address are not decoded. Any other kind of address is named, so its owner learns why it won't do.
 *
 * This file has two identical copies: packages/web/src/lib/zcash-address.ts (the feedback form)
 * and packages/web-vote/src/zcash-address.ts (the Worker that takes the letters). The site's
 * tests check that they still match.
 */

export type AddressProblem =
  | 'empty'
  | 'transparent'
  | 'quantumSafe'
  | 'sapling'
  | 'newUnified'
  | 'evm'
  | 'testnet'
  | 'invalid'

export type AddressCheck = { ok: true; address: string } | { ok: false; problem: AddressProblem }

/** The addresses a prize can't go to, by how they start */
const OTHER_KINDS: readonly (readonly [RegExp, AddressProblem])[] = [
  [/^(?:t1|t3|tex1)/, 'transparent'],
  [
    /^(?:utest1|uregtest1|zutest1|zuregtest1|ztestsapling1|zregtestsapling1|tm|t2|textest1|tutest1|turegtest1)/,
    'testnet'
  ],
  [/^tu1/, 'quantumSafe'],
  // Since NU8 no value can enter the Sapling pool (ZIP 219): only Sapling funds can pay these
  [/^zs1/, 'sapling'],
  // Unified addresses with shielded receivers only (ZIP 316, Revision 2), which Noir can't pay yet
  [/^zu1/, 'newUnified'],
  [/^0x/, 'evm']
]

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'
const GENERATORS = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3]
const BECH32M = 0x2bc830a3

/** Unified addresses are exempt from Bech32m's limit of 90 characters (ZIP 316) */
const MAX_LENGTH = 1024

function polymod(values: readonly number[]): number {
  let checksum = 1
  for (const value of values) {
    const top = checksum >>> 25
    checksum = ((checksum & 0x1ffffff) << 5) ^ value
    GENERATORS.forEach((generator, bit) => {
      if ((top >>> bit) & 1) checksum ^= generator
    })
  }
  return checksum
}

/**
 * The prefix and the 5-bit data words (without the checksum) of a Bech32m string; null when the
 * string isn't one, or its checksum is wrong.
 */
export function decodeBech32m(text: string): { prefix: string; words: number[] } | null {
  if (text.length < 8 || text.length > MAX_LENGTH) return null
  const lower = text.toLowerCase()
  if (text !== lower && text !== text.toUpperCase()) return null
  const separator = lower.lastIndexOf('1')
  if (separator < 1 || separator + 7 > lower.length) return null
  const prefix = lower.slice(0, separator)
  const codes = [...prefix].map(char => char.charCodeAt(0))
  if (codes.some(code => code < 33 || code > 126)) return null
  const words: number[] = []
  for (const char of lower.slice(separator + 1)) {
    const word = CHARSET.indexOf(char)
    if (word === -1) return null
    words.push(word)
  }
  const expanded = [...codes.map(code => code >> 5), 0, ...codes.map(code => code & 31)]
  if (polymod([...expanded, ...words]) !== BECH32M) return null
  return { prefix, words: words.slice(0, -6) }
}

/** 5-bit words to bytes; null when the leftover padding bits are not all zero */
function toBytes(words: readonly number[]): number[] | null {
  let buffer = 0
  let bits = 0
  const bytes: number[] = []
  for (const word of words) {
    buffer = (buffer << 5) | word
    bits += 5
    if (bits >= 8) {
      bits -= 8
      bytes.push((buffer >> bits) & 0xff)
    }
    buffer &= (1 << bits) - 1
  }
  return bits < 5 && buffer === 0 ? bytes : null
}

export function checkShieldedAddress(input: string): AddressCheck {
  // Long addresses often come out of a copy split over lines
  const text = input.replace(/\s+/g, '')
  if (text === '') return { ok: false, problem: 'empty' }
  const lower = text.toLowerCase()
  const other = OTHER_KINDS.find(([start]) => start.test(lower))
  if (other) return { ok: false, problem: other[1] }
  const decoded = decodeBech32m(text)
  const bytes = decoded?.prefix === 'u' ? toBytes(decoded.words) : null
  // F4Jumble, which every unified address goes through, needs at least 48 bytes
  if (bytes && bytes.length >= 48) return { ok: true, address: lower }
  return { ok: false, problem: 'invalid' }
}
