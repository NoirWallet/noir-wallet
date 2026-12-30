import { isNearBridgeFungibleContract } from '@/core/chains/near/near-portfolio-assets'
import { normalizeRheaSwapNearTokenAssetId } from '@/core/services/rhea-swap/rhea-swap-model'

export interface SavedSwapTokenSelection {
  readonly tokenInId: string | null
  readonly tokenOutId: string | null
  readonly tokenInSymbol?: string
  readonly tokenOutSymbol?: string
  /** Present for the wrap.near holding. True is native NEAR. False is wNEAR. */
  readonly tokenInNative?: boolean
  readonly tokenOutNative?: boolean
}

function rewriteSavedBareNearTokenId(assetId: string | null): string | null {
  if (
    assetId === null ||
    assetId.includes(':') ||
    assetId.includes('/') ||
    /^0x[0-9a-f]{40}$/.test(assetId) ||
    isNearBridgeFungibleContract(assetId)
  ) {
    return assetId
  }
  return normalizeRheaSwapNearTokenAssetId(assetId, 'near', assetId)
}

const WRAP_PROTOCOL_ASSET_ID = 'nep141:wrap.near'

function isWrapProtocolAsset(assetId: string | null | undefined): boolean {
  return (
    assetId === WRAP_PROTOCOL_ASSET_ID || assetId?.endsWith(`/${WRAP_PROTOCOL_ASSET_ID}`) === true
  )
}

/**
 * Old saved rows have no native flag. wNEAR is the wrapped holding.
 * NEAR on this wrap asset is the native holding. Other assets stay unset.
 */
export function inferSavedWrapNative(
  assetId: string | null | undefined,
  symbol: string | undefined,
  explicit: boolean | undefined
): boolean | undefined {
  if (!isWrapProtocolAsset(assetId)) return undefined
  if (typeof explicit === 'boolean') return explicit
  if (symbol === 'wNEAR') return false
  if (symbol === 'NEAR') return true
  return undefined
}

export function normalizeSavedSwapTokenSelection(
  selection: SavedSwapTokenSelection
): SavedSwapTokenSelection {
  const tokenInId = rewriteSavedBareNearTokenId(selection.tokenInId)
  const tokenOutId = rewriteSavedBareNearTokenId(selection.tokenOutId)
  const tokenInNative = inferSavedWrapNative(
    tokenInId,
    selection.tokenInSymbol,
    selection.tokenInNative
  )
  const tokenOutNative = inferSavedWrapNative(
    tokenOutId,
    selection.tokenOutSymbol,
    selection.tokenOutNative
  )
  return {
    tokenInId,
    tokenOutId,
    ...(selection.tokenInSymbol === undefined ? {} : { tokenInSymbol: selection.tokenInSymbol }),
    ...(selection.tokenOutSymbol === undefined ? {} : { tokenOutSymbol: selection.tokenOutSymbol }),
    ...(tokenInNative === undefined ? {} : { tokenInNative }),
    ...(tokenOutNative === undefined ? {} : { tokenOutNative })
  }
}
