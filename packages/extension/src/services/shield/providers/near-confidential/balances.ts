import {
  getConfidentialAvailableForAsset,
  type ConfidentialPortfolioBalance
} from '@/core/portfolio/confidential-funding-portfolio'
import { decodeConfidentialTokenId } from '@/services/clients/near-intents/confidential/token-id'

type ProviderBalance = Readonly<{ tokenId: string; available: string }>

export function toConfidentialPortfolioBalances(
  balances: readonly ProviderBalance[]
): readonly ConfidentialPortfolioBalance[] {
  return balances.map(({ tokenId, available }) => ({
    tokenId,
    available,
    ...decodeConfidentialTokenId(tokenId)
  }))
}

export function getNearConfidentialAvailableForAsset(
  balances: readonly ProviderBalance[],
  protocolAssetId: string
): string | null {
  return getConfidentialAvailableForAsset(
    toConfidentialPortfolioBalances(balances),
    protocolAssetId
  )
}
