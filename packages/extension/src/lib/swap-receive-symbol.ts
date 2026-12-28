import { formatSymbol } from '@/lib/format'

const NEAR_WRAP_PROTOCOL_ASSET_ID = 'nep141:wrap.near'
const NEAR_WRAP_ADDRESS = 'wrap.near'

/** Fields needed to recognize a NEAR-chain wrap.near receipt. The quote token is not rewritten. */
interface SwapReceiveSymbolToken {
  readonly symbol?: string
  readonly blockchain?: string
  readonly rheaChainId?: string
  readonly assetId?: string
  readonly rheaAddress?: string
  readonly contractAddress?: string | null
}

function isNearChain(token: SwapReceiveSymbolToken): boolean {
  return token.blockchain?.toLowerCase() === 'near' || token.rheaChainId?.toLowerCase() === 'near'
}

function isWrapNearProtocolAsset(assetId: string | undefined): boolean {
  return (
    assetId === NEAR_WRAP_PROTOCOL_ASSET_ID ||
    assetId?.endsWith(`/${NEAR_WRAP_PROTOCOL_ASSET_ID}`) === true
  )
}

function isWrapNearAddress(address: string | null | undefined): boolean {
  const normalized = address?.toLowerCase()
  return normalized === NEAR_WRAP_ADDRESS || normalized === NEAR_WRAP_PROTOCOL_ASSET_ID
}

/**
 * Public Swap pays native NEAR when the quoted destination is wrap.near.
 * The catalog row and quote asset stay `nep141:wrap.near`.
 */
function isNearWrapReceiveToken(token: SwapReceiveSymbolToken): boolean {
  const protocolAsset = isWrapNearProtocolAsset(token.assetId)
  const wrapAddress =
    isWrapNearAddress(token.rheaAddress) || isWrapNearAddress(token.contractAddress)
  if (!protocolAsset && !wrapAddress) return false
  if (isNearChain(token)) return true
  const chainKnown = Boolean(token.blockchain || token.rheaChainId)
  return !chainKnown && protocolAsset
}

/** Receive label for a swap destination. Other tokens keep `formatSymbol`. */
export function formatSwapReceiveSymbol(token: SwapReceiveSymbolToken | null | undefined): string {
  if (!token) return ''
  if (isNearWrapReceiveToken(token)) return 'NEAR'
  return formatSymbol(token.symbol)
}
