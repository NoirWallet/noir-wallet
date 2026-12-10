import type { NearIntentsOrder, NearIntentsViewer } from './types'

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/
const STRING_LIMIT = 512

export function isOneClickDepositMemo(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= STRING_LIMIT &&
    !CONTROL_CHARACTERS.test(value)
  )
}

export function parseNearIntentsDepositMemo(value: unknown, label = '1Click deposit memo'): string {
  if (!isOneClickDepositMemo(value)) throw new Error(`${label} is invalid`)
  return value
}

export function parseNearIntentsViewer(value: unknown): NearIntentsViewer {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('1Click viewer must be an object')
  }
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error('1Click viewer must be an object')
  }
  const { chainFamily, signingMode, walletAddress } = value as Record<string, unknown>
  const required =
    signingMode === undefined
      ? ['chainFamily', 'walletAddress']
      : ['chainFamily', 'walletAddress', 'signingMode']
  if (
    Object.keys(value).length !== required.length ||
    required.some(key => !Object.prototype.hasOwnProperty.call(value, key))
  ) {
    throw new Error('1Click viewer has invalid fields')
  }
  if (
    (chainFamily !== 'evm' &&
      chainFamily !== 'solana' &&
      chainFamily !== 'near' &&
      chainFamily !== 'btc' &&
      chainFamily !== 'zcash') ||
    (signingMode !== undefined &&
      signingMode !== 'derived' &&
      signingMode !== 'transparent' &&
      signingMode !== 'public' &&
      signingMode !== 'private')
  ) {
    throw new Error('1Click viewer is invalid')
  }
  if (
    typeof walletAddress !== 'string' ||
    !walletAddress ||
    walletAddress.trim() !== walletAddress ||
    walletAddress.length > STRING_LIMIT ||
    CONTROL_CHARACTERS.test(walletAddress)
  ) {
    throw new Error('1Click viewer address must be a bounded non-empty string')
  }
  return Object.freeze({
    chainFamily,
    walletAddress,
    ...(signingMode === undefined ? {} : { signingMode })
  })
}

export function createOneClickOrder(
  depositAddress: string,
  depositMemo?: string,
  viewer?: NearIntentsViewer
): NearIntentsOrder {
  return Object.freeze({
    depositAddress,
    ...(depositMemo === undefined ? {} : { depositMemo: parseNearIntentsDepositMemo(depositMemo) }),
    ...(viewer ? { viewer: Object.freeze({ ...viewer }) } : {})
  })
}
