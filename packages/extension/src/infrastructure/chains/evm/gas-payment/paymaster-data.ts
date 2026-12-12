import { maxTokenCostFromComponents, type UserOperationGasComponents } from './cost'

const HEADER_BYTES = 2
const VALID_TIME_BYTES = 6
const ADDRESS_BYTES = 20
const UINT128_BYTES = 16
const UINT256_BYTES = 32
const FIXED_TAIL_BYTES =
  VALID_TIME_BYTES * 2 +
  ADDRESS_BYTES +
  UINT128_BYTES +
  UINT256_BYTES +
  UINT128_BYTES +
  ADDRESS_BYTES
const SIGNATURE_LENGTHS = new Set([64, 65])

const FLAG_CONSTANT_FEE = 0x01
const FLAG_RECIPIENT = 0x02
const FLAG_PRE_FUND = 0x04

export interface ParsedErc20PaymasterData {
  readonly mode: number
  readonly allowAllBundlers: boolean
  readonly constantFeePresent: boolean
  readonly recipientPresent: boolean
  readonly preFundPresent: boolean
  readonly validUntil: bigint
  readonly validAfter: bigint
  readonly token: `0x${string}`
  readonly postOpGas: bigint
  readonly exchangeRate: bigint
  readonly paymasterValidationGasLimit: bigint
  readonly treasury: `0x${string}`
  readonly preFund: bigint
  readonly constantFee: bigint
  readonly recipient: `0x${string}`
  readonly signature: `0x${string}`
}

export interface PaymasterDataCheck {
  readonly ok: boolean
  readonly maxCostToken: bigint
  readonly parsed?: ParsedErc20PaymasterData
  readonly reason?: 'token' | 'paymaster' | 'cap' | 'malformed'
}

function decodeHex(value: string): Uint8Array {
  if (!/^0x(?:[0-9a-fA-F]{2})*$/.test(value) || value.length < 2) {
    throw new Error('Invalid paymaster data')
  }
  const body = value.slice(2)
  const bytes = new Uint8Array(body.length / 2)
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(body.slice(index * 2, index * 2 + 2), 16)
  }
  return bytes
}

function readUint(bytes: Uint8Array, offset: number, size: number): bigint {
  let value = 0n
  for (let index = 0; index < size; index += 1) {
    value = (value << 8n) + BigInt(bytes[offset + index] ?? 0)
  }
  return value
}

function readAddress(bytes: Uint8Array, offset: number): `0x${string}` {
  let hex = '0x'
  for (let index = 0; index < ADDRESS_BYTES; index += 1) {
    hex += (bytes[offset + index] ?? 0).toString(16).padStart(2, '0')
  }
  return hex as `0x${string}`
}

function readHex(bytes: Uint8Array, offset: number, size: number): `0x${string}` {
  let hex = '0x'
  for (let index = 0; index < size; index += 1) {
    hex += (bytes[offset + index] ?? 0).toString(16).padStart(2, '0')
  }
  return hex as `0x${string}`
}

/**
 * ERC-20 singleton `paymasterData` (not the packed paymasterAndData prefix).
 * Optional fields follow the flag byte in this order: preFund, constantFee, recipient.
 * preFund and constantFee are uint128. The remainder is a 64 or 65 byte signature.
 */
export function parseErc20PaymasterData(paymasterData: string): ParsedErc20PaymasterData {
  const bytes = decodeHex(paymasterData)
  if (bytes.length < HEADER_BYTES + FIXED_TAIL_BYTES) {
    throw new Error('Paymaster data is too short')
  }
  const modeByte = bytes[0] ?? 0
  const flags = bytes[1] ?? 0
  if ((flags & 0xf8) !== 0) throw new Error('Paymaster data has reserved flags set')
  const mode = modeByte >> 1
  if (mode !== 1) throw new Error('Paymaster data is not ERC-20 mode')
  let offset = HEADER_BYTES
  const validUntil = readUint(bytes, offset, VALID_TIME_BYTES)
  offset += VALID_TIME_BYTES
  const validAfter = readUint(bytes, offset, VALID_TIME_BYTES)
  offset += VALID_TIME_BYTES
  const token = readAddress(bytes, offset)
  offset += ADDRESS_BYTES
  const postOpGas = readUint(bytes, offset, UINT128_BYTES)
  offset += UINT128_BYTES
  const exchangeRate = readUint(bytes, offset, UINT256_BYTES)
  offset += UINT256_BYTES
  const paymasterValidationGasLimit = readUint(bytes, offset, UINT128_BYTES)
  offset += UINT128_BYTES
  const treasury = readAddress(bytes, offset)
  offset += ADDRESS_BYTES

  const preFundPresent = (flags & FLAG_PRE_FUND) !== 0
  const constantFeePresent = (flags & FLAG_CONSTANT_FEE) !== 0
  const recipientPresent = (flags & FLAG_RECIPIENT) !== 0
  let preFund = 0n
  let constantFee = 0n
  let recipient: `0x${string}` = '0x0000000000000000000000000000000000000000'
  if (preFundPresent) {
    if (offset + UINT128_BYTES > bytes.length) throw new Error('Paymaster pre-fund is truncated')
    preFund = readUint(bytes, offset, UINT128_BYTES)
    offset += UINT128_BYTES
  }
  if (constantFeePresent) {
    if (offset + UINT128_BYTES > bytes.length)
      throw new Error('Paymaster constant fee is truncated')
    constantFee = readUint(bytes, offset, UINT128_BYTES)
    offset += UINT128_BYTES
  }
  if (recipientPresent) {
    if (offset + ADDRESS_BYTES > bytes.length) throw new Error('Paymaster recipient is truncated')
    recipient = readAddress(bytes, offset)
    offset += ADDRESS_BYTES
  }
  const signatureLength = bytes.length - offset
  if (!SIGNATURE_LENGTHS.has(signatureLength)) {
    throw new Error('Paymaster signature length is invalid')
  }
  if (token === '0x0000000000000000000000000000000000000000' || exchangeRate === 0n) {
    throw new Error('Paymaster token quote is invalid')
  }
  return Object.freeze({
    mode,
    allowAllBundlers: (modeByte & 0x01) === 1,
    constantFeePresent,
    recipientPresent,
    preFundPresent,
    validUntil,
    validAfter,
    token,
    postOpGas,
    exchangeRate,
    paymasterValidationGasLimit,
    treasury,
    preFund,
    constantFee,
    recipient,
    signature: readHex(bytes, offset, signatureLength)
  })
}

function writeUint(target: number[], value: bigint, size: number): void {
  if (value < 0n || value >= 1n << (8n * BigInt(size))) throw new Error('Paymaster field overflows')
  for (let shift = size - 1; shift >= 0; shift -= 1) {
    target.push(Number((value >> (8n * BigInt(shift))) & 0xffn))
  }
}

function writeAddress(target: number[], address: string): void {
  const body = address.slice(2)
  for (let index = 0; index < body.length; index += 2) {
    target.push(Number.parseInt(body.slice(index, index + 2), 16))
  }
}

/** Test and fixture helper. Optional fields are preFund, constantFee, then recipient. */
export function encodeErc20PaymasterData(input: {
  readonly allowAllBundlers?: boolean
  readonly validUntil: bigint
  readonly validAfter: bigint
  readonly token: `0x${string}`
  readonly postOpGas: bigint
  readonly exchangeRate: bigint
  readonly paymasterValidationGasLimit: bigint
  readonly treasury: `0x${string}`
  readonly preFund?: bigint
  readonly constantFee?: bigint
  readonly recipient?: `0x${string}`
  readonly signature: `0x${string}`
}): `0x${string}` {
  const flags =
    (input.constantFee !== undefined ? FLAG_CONSTANT_FEE : 0) |
    (input.recipient !== undefined ? FLAG_RECIPIENT : 0) |
    (input.preFund !== undefined ? FLAG_PRE_FUND : 0)
  const bytes: number[] = [input.allowAllBundlers ? 0x03 : 0x02, flags]
  writeUint(bytes, input.validUntil, VALID_TIME_BYTES)
  writeUint(bytes, input.validAfter, VALID_TIME_BYTES)
  writeAddress(bytes, input.token)
  writeUint(bytes, input.postOpGas, UINT128_BYTES)
  writeUint(bytes, input.exchangeRate, UINT256_BYTES)
  writeUint(bytes, input.paymasterValidationGasLimit, UINT128_BYTES)
  writeAddress(bytes, input.treasury)
  if (input.preFund !== undefined) writeUint(bytes, input.preFund, UINT128_BYTES)
  if (input.constantFee !== undefined) writeUint(bytes, input.constantFee, UINT128_BYTES)
  if (input.recipient !== undefined) writeAddress(bytes, input.recipient)
  const signature = input.signature.slice(2)
  if (signature.length !== 128 && signature.length !== 130) {
    throw new Error('Paymaster signature length is invalid')
  }
  for (let index = 0; index < signature.length; index += 2) {
    bytes.push(Number.parseInt(signature.slice(index, index + 2), 16))
  }
  return `0x${bytes.map(byte => byte.toString(16).padStart(2, '0')).join('')}`
}

export function checkErc20PaymasterData(input: {
  readonly paymaster: string
  readonly paymasterData: string
  readonly expectedPaymaster: string
  readonly expectedToken: string
  readonly gas: UserOperationGasComponents
  readonly maxFeePerGas: bigint
  readonly approveAmount: bigint
}): PaymasterDataCheck {
  let parsed: ParsedErc20PaymasterData
  try {
    parsed = parseErc20PaymasterData(input.paymasterData)
  } catch {
    return Object.freeze({ ok: false, maxCostToken: 0n, reason: 'malformed' })
  }
  const maxCostToken = maxTokenCostFromComponents(input.gas, {
    postOpGas: parsed.postOpGas,
    maxFeePerGas: input.maxFeePerGas,
    exchangeRate: parsed.exchangeRate
  })
  if (parsed.token.toLowerCase() !== input.expectedToken.toLowerCase()) {
    return Object.freeze({ ok: false, maxCostToken, parsed, reason: 'token' })
  }
  if (input.paymaster.toLowerCase() !== input.expectedPaymaster.toLowerCase()) {
    return Object.freeze({ ok: false, maxCostToken, parsed, reason: 'paymaster' })
  }
  if (maxCostToken > input.approveAmount) {
    return Object.freeze({ ok: false, maxCostToken, parsed, reason: 'cap' })
  }
  return Object.freeze({ ok: true, maxCostToken, parsed })
}
