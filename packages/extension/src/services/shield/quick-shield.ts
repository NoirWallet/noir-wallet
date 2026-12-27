import Big from 'big.js'
import type { PortfolioAssetView, PortfolioReadModel } from '@/core/portfolio'
import { getZcashChainId, type ChainDefinition } from '@/core/chains/registry'
import { getNearMoveChainIds } from '@/core/chains/near/near-incognito-move'
import { keySourceSupportsChainFamily } from '@/core/accounts/application/key-source-chain-policy'
import {
  getAccountExecutionCapabilities,
  hardwareSupportsChainFamily
} from '@/core/wallet/execution-capability'
import { getFundingSourceUnavailableReason } from '@/core/wallet/funding-source'
import type { ChainFeatureFlagValue } from '@/config/multichain-feature-flags'
import { isNewWalletFamilyEnabled } from '@/core/chains/feature-runtime-policy'
import { findAssetPrice, type AssetPriceReadModel } from '@/core/prices'
import type { SwapToken } from '@/core/chains/swap-token-catalog'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import type { Network } from '@/types'
import type { ShieldProvider } from '@/services/shield/provider-registry'
import { getAssetDomainRaw } from '@/services/portfolio/asset-domains'
import { resolveManagedIntentsCatalog } from '@/services/tokens/intents-asset-manager-client'
import { canAuthorizeNearConfidentialShield } from './login'
import type { NearMessageKeyFacts } from '@/core/chains/near/key-capabilities'
import { getShieldTransferChainIds, listShieldFundingAssets } from './transfer'
import { calculateTokenFiatValue } from '@/services/tokens/token-balance-format'
import { getConfidentialZcashTransferRecipients } from '@/services/chains/zcash/zcash-self-transfer'
import { canFundNativeZecConfidential } from './swap-zec-sources'
import type { AccountNetworksView } from '@/services/account/account-networks-client'
import { canShieldSolanaFromPublic, listSolanaShieldDepositAssets } from './solana-shield-deposit'

export interface QuickShieldAsset {
  readonly asset: PortfolioAssetView
  readonly chain: ChainDefinition
  readonly availableRaw: string
  readonly providers: readonly [ShieldProvider, ...ShieldProvider[]]
  readonly priceUsd: string | null
}
export function quickShieldSpendableRaw(
  asset: PortfolioAssetView,
  nativeZec = false,
  includeBonsai = false
): string | null {
  const publicRaw = getAssetDomainRaw(asset, 'public')
  const spendable = nativeZec ? asset.balance.shieldableRaw : asset.balance.availableRaw
  if (publicRaw == null || spendable == null) return null
  const confirmed =
    nativeZec && includeBonsai
      ? BigInt(asset.balance.bonsaiRaw ?? '0') - BigInt(asset.balance.bonsaiPendingRaw ?? '0')
      : 0n
  const available = BigInt(spendable) + confirmed
  return available < BigInt(publicRaw) ? available.toString() : publicRaw
}

export function getQuickShieldAssets({
  model,
  account,
  network,
  bonsaiEnabled,
  catalog,
  prices,
  enabledFlags,
  nearMessageKey
}: {
  readonly model: PortfolioReadModel
  readonly account: AccountNetworksView
  readonly network: Network
  readonly bonsaiEnabled: boolean
  readonly catalog: readonly SwapToken[]
  readonly prices: AssetPriceReadModel | null
  readonly enabledFlags: readonly ChainFeatureFlagValue[]
  readonly nearMessageKey?: NearMessageKeyFacts | null
}): QuickShieldAsset[] {
  const { walletSource } = account
  const { zcash } = getAccountExecutionCapabilities(walletSource)
  const mainnet = network === 'mainnet'
  const canLogin = canAuthorizeNearConfidentialShield(account, mainnet, nearMessageKey)
  const canFundNear =
    walletSource.kind === 'hardware'
      ? hardwareSupportsChainFamily(walletSource, 'near')
      : keySourceSupportsChainFamily(walletSource, 'near')
  const nearChains = new Set<string>([
    ...getShieldTransferChainIds(
      account,
      canLogin && isNewWalletFamilyEnabled('evm', enabledFlags)
    ),
    ...(canLogin && canFundNear ? getNearMoveChainIds({ account, mainnet, enabledFlags }) : [])
  ])
  const nativeZcashChain = getZcashChainId(network)
  const nativeZcashEnabled =
    isNewWalletFamilyEnabled('zcash', enabledFlags) &&
    zcash.supported &&
    !getFundingSourceUnavailableReason(zcash.keySource, 'transparent')
  const nearZcashEnabled = canFundNativeZecConfidential({
    account,
    network,
    enabledFlags,
    keySource: zcash.keySource,
    fundingSource: 'transparent'
  })
  const nearAssets = new Set(
    nearChains.size || nearZcashEnabled
      ? listShieldFundingAssets(model, resolveManagedIntentsCatalog(catalog), catalog, network).map(
          entry => entry.asset.asset.id
        )
      : []
  )
  const solanaAssets = new Set(
    canShieldSolanaFromPublic(account, network, enabledFlags)
      ? listSolanaShieldDepositAssets(model, catalog, network).map(item => item.asset.asset.id)
      : []
  )
  const zcashAddresses = getConfidentialZcashTransferRecipients(account, network)
  const hasTransparentAddress = zcashAddresses.some(address => address.privacy === 'transparent')
  const canShieldNativeZcash =
    nativeZcashEnabled &&
    hasTransparentAddress &&
    zcashAddresses.some(address => address.privacy === 'shielded')
  const rows: QuickShieldAsset[] = []

  for (const { chain, assets } of model.chains) {
    if (chain.capabilities.transaction.status !== 'available') continue
    for (const asset of assets) {
      const nativeZec = chain.id === nativeZcashChain && asset.asset.kind === 'native'
      const availableRaw = quickShieldSpendableRaw(
        asset,
        nativeZec,
        canShieldNativeZcash && zcash.bonsai && bonsaiEnabled
      )
      if (availableRaw === null || BigInt(availableRaw) <= 0n) continue

      const providers: ShieldProvider[] = []
      if (nativeZec && canShieldNativeZcash) providers.push('zcash-shield')
      if (
        nearAssets.has(asset.asset.id) &&
        (nativeZec ? nearZcashEnabled && hasTransparentAddress : nearChains.has(chain.id))
      ) {
        providers.push('near-confidential')
      }
      if (solanaAssets.has(asset.asset.id)) providers.push('near-confidential')
      const [provider, ...otherProviders] = providers
      if (!provider) continue

      rows.push({
        asset,
        chain,
        availableRaw,
        providers: [provider, ...otherProviders],
        priceUsd: findAssetPrice(prices, asset.asset.id)?.priceUsd ?? null
      })
    }
  }

  return rows
}

export function getQuickShieldTotalUsd(assets: readonly QuickShieldAsset[]): string | null {
  let total: Big | null = null
  for (const { asset, availableRaw, priceUsd } of assets) {
    if (priceUsd === null) continue
    const amount = formatBaseUnitDecimalAmount(availableRaw, asset.metadata.decimals)
    const valueUsd = calculateTokenFiatValue(amount, priceUsd)
    if (valueUsd === null) continue
    total = total === null ? new Big(valueUsd) : total.plus(valueUsd)
  }
  return total?.toFixed() ?? null
}
