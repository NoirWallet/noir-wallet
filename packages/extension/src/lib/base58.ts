const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

export function decodeBase58(
  value: unknown,
  expectedBytes: number,
  label: string,
  maximumCharacters = 128
): Uint8Array {
  if (typeof value !== 'string') throw new Error(`${label} must encode ${expectedBytes} bytes`)
  if (value.length === 0 || value.length > maximumCharacters) {
    throw new Error(`${label} must be bounded base58`)
  }
  const littleEndianBytes = [0]
  for (const character of value) {
    const digit = BASE58_ALPHABET.indexOf(character)
    if (digit < 0) throw new Error(`${label} must be base58`)
    let carry = digit
    for (let index = 0; index < littleEndianBytes.length; index += 1) {
      carry += littleEndianBytes[index] * 58
      littleEndianBytes[index] = carry & 0xff
      carry >>= 8
    }
    while (carry > 0) {
      littleEndianBytes.push(carry & 0xff)
      carry >>= 8
    }
  }
  let leadingZeroBytes = 0
  while (value[leadingZeroBytes] === '1') leadingZeroBytes += 1
  const significantBytes =
    littleEndianBytes.length === 1 && littleEndianBytes[0] === 0 ? 0 : littleEndianBytes.length
  if (leadingZeroBytes + significantBytes !== expectedBytes) {
    throw new Error(`${label} must encode ${expectedBytes} bytes`)
  }
  const decoded = new Uint8Array(expectedBytes)
  for (let index = 0; index < significantBytes; index += 1) {
    decoded[leadingZeroBytes + index] = littleEndianBytes[significantBytes - index - 1]
  }
  return decoded
}

export function parseBase58(value: unknown, expectedBytes: number, label: string): string {
  if (typeof value !== 'string') throw new Error(`${label} must encode ${expectedBytes} bytes`)
  decodeBase58(value, expectedBytes, label)
  return value
}

export function hasBase58ByteLength(value: unknown, expectedBytes: number): value is string {
  try {
    decodeBase58(value, expectedBytes, 'Value')
    return true
  } catch {
    return false
  }
}

export function encodeBase58(bytes: Uint8Array): string {
  const digits = [0]
  for (const byte of bytes) {
    let carry = byte
    for (let index = 0; index < digits.length; index += 1) {
      carry += digits[index] << 8
      digits[index] = carry % 58
      carry = Math.floor(carry / 58)
    }
    while (carry > 0) {
      digits.push(carry % 58)
      carry = Math.floor(carry / 58)
    }
  }
  let leadingZeroBytes = 0
  while (bytes[leadingZeroBytes] === 0) leadingZeroBytes += 1
  const significantDigits = digits.length === 1 && digits[0] === 0 ? 0 : digits.length
  let encoded = '1'.repeat(leadingZeroBytes)
  for (let index = significantDigits - 1; index >= 0; index -= 1) {
    encoded += BASE58_ALPHABET[digits[index]]
  }
  return encoded
}
