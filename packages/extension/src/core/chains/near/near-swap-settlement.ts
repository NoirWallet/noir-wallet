/**
 * How a selected NEAR / wNEAR pair settles.
 * Both holdings share `nep141:wrap.near` and the quote address `wrap.near`.
 * `isNative` plus `contractAddress` is the holding. The protocol asset id is not.
 */

const NEAR_CHAIN = 'near'
const WRAP_ADDRESS = 'wrap.near'
const WRAP_PROTOCOL_ASSET_ID = 'nep141:wrap.near'
const WRAP_DECIMALS = 24

export interface NearSwapSettlementToken {
  readonly chain: string
  readonly assetId: string
  readonly rheaAddress: string
  readonly contractAddress: string | null
  readonly isNative: boolean
  readonly symbol: string
  readonly decimals: number
}

export type NearSwapSettlement =
  | Readonly<{ kind: 'direct-wrap' }>
  | Readonly<{ kind: 'direct-unwrap' }>
  | Readonly<{ kind: 'rhea'; input: 'full-native' | 'spend-wrapped' | 'other' }>
  | Readonly<{ kind: 'unavailable' }>

function isWrapProtocolAsset(assetId: string): boolean {
  return assetId === WRAP_PROTOCOL_ASSET_ID || assetId.endsWith(`/${WRAP_PROTOCOL_ASSET_ID}`)
}

function isNearWrapQuote(token: NearSwapSettlementToken): boolean {
  return (
    token.chain === NEAR_CHAIN &&
    token.decimals === WRAP_DECIMALS &&
    token.rheaAddress === WRAP_ADDRESS &&
    isWrapProtocolAsset(token.assetId)
  )
}

/** Native NEAR row cloned beside the catalog wNEAR row. */
export function isNativeNearHolding(token: NearSwapSettlementToken): boolean {
  return isNearWrapQuote(token) && token.isNative && token.contractAddress === null
}

/** Catalog wNEAR row. The quote address stays wrap.near. */
export function isWrappedNearHolding(token: NearSwapSettlementToken): boolean {
  return isNearWrapQuote(token) && !token.isNative && token.contractAddress === WRAP_ADDRESS
}

export function resolveNearSwapSettlement(
  tokenIn: NearSwapSettlementToken,
  tokenOut: NearSwapSettlementToken
): NearSwapSettlement {
  const nativeIn = isNativeNearHolding(tokenIn)
  const wrappedIn = isWrappedNearHolding(tokenIn)
  const nativeOut = isNativeNearHolding(tokenOut)
  const wrappedOut = isWrappedNearHolding(tokenOut)
  if (nativeIn && wrappedOut) return Object.freeze({ kind: 'direct-wrap' })
  if (wrappedIn && nativeOut) return Object.freeze({ kind: 'direct-unwrap' })
  if (wrappedOut) return Object.freeze({ kind: 'unavailable' })
  if (nativeIn) return Object.freeze({ kind: 'rhea', input: 'full-native' })
  if (wrappedIn) return Object.freeze({ kind: 'rhea', input: 'spend-wrapped' })
  return Object.freeze({ kind: 'rhea', input: 'other' })
}
