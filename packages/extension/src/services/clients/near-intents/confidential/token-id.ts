// Mainnet uses this shared treasury namespace; arbitrary IMT suffix matches are not equivalent assets.
// https://docs.near-intents.org/integration/market-makers/confidential-intents
export const CONFIDENTIAL_PRIVATE_TREASURY_ACCOUNT_ID =
  '51e8f94d77b5e90dc9852ca6113771e11e8382ce69473a75e313e41665de7cbe'

const treasuryPrefix = `imt:${CONFIDENTIAL_PRIVATE_TREASURY_ACCOUNT_ID}:`

export function confidentialPrivateTokenId(protocolAssetId: string): string {
  return `${treasuryPrefix}${protocolAssetId}`
}

export function decodeConfidentialTokenId(tokenId: string): {
  readonly protocolAssetId: string
  readonly privateTreasury: boolean
} {
  const privateTreasury = tokenId.startsWith(treasuryPrefix)
  const protocolAssetId = privateTreasury ? tokenId.slice(treasuryPrefix.length) : tokenId
  return { protocolAssetId, privateTreasury }
}
