import Big from 'big.js'
import type { PortfolioAssetView, PortfolioReadModel } from '@/core/portfolio'
import { getZcashChainId, type ChainDefinition } from '@/core/chains/registry'
import { getNearMoveChainIds } from '@/core/chains/near/near-incognito-move'
import { NEAR_MAINNET_CHAIN_ID } from '@/core/chains/near/near-portfolio-assets'
import type { ChainFeatureFlagValue } from '@/config/multichain-feature-flags'
import { isNewWalletFamilyEnabled } from '@/core/chains/feature-runtime-policy'
import { findAssetPrice, type AssetPriceReadModel } from '@/core/prices'
import type { SwapToken } from '@/core/services/intents-api'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import type { Network } from '@/types'
import { getAssetDomainRaw, type ShieldProvider } from './asset-domains'
import { resolveManagedIntentsCatalog } from './intents-asset-manager-client'
import { accountShieldLoginKind, canAuthorizeNearConfidentialShield } from './shield-login'
import type { NearMessageKeyFacts } from '@/core/chains/near/key-capabilities'
import { getShieldTransferChainIds, listShieldFundingAssets } from './shield-transfer'
import { calculateTokenFiatValue } from './token-balance-format'
import { getConfidentialZcashTransferRecipients } from './zcash-self-transfer'
import { canFundNativeZecConfidential } from './shield-swap-zec-sources'
import type { AccountNetworksView } from './account-networks-client'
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
  const shieldLoginKind = accountShieldLoginKind(account, nearMessageKey)
  const nearAddressShield = shieldLoginKind === 'near' || shieldLoginKind === 'near-ledger'
  const nearConfidentialChain =
    nearAddressShield &&
    canAuthorizeNearConfidentialShield(account, network === 'mainnet', nearMessageKey)
  // An EVM principal still deposits its own NEAR public balance. The NEAR
  // account sends the deposit; the confidential recipient stays the EVM session.
  const nearPublicDepositChains =
    !nearAddressShield &&
    canAuthorizeNearConfidentialShield(account, network === 'mainnet', nearMessageKey)
      ? getNearMoveChainIds({
          account,
          mainnet: network === 'mainnet',
          enabledFlags
        })
      : []
  const nearChains = new Set<string>([
    // A NEAR principal does not fund the shared EVM Shield account.
    ...(nearAddressShield
      ? []
      : getShieldTransferChainIds(
          account,
          network === 'mainnet' && isNewWalletFamilyEnabled('evm', enabledFlags)
        )),
    ...(nearConfidentialChain ? [NEAR_MAINNET_CHAIN_ID] : []),
    ...nearPublicDepositChains
  ])
  const nativeZcashChain = getZcashChainId(network)
  const { walletSource } = account
  const nativeZcashEnabled =
    isNewWalletFamilyEnabled('zcash', enabledFlags) &&
    (walletSource.kind === 'software' ||
      (walletSource.kind === 'hardware' &&
        walletSource.hardware.vendor === 'ledger' &&
        walletSource.hardware.capabilities.includes('zcash')))
  const nearZcashEnabled = canFundNativeZecConfidential({
    account,
    network,
    enabledFlags,
    keySource:
      walletSource.kind === 'hardware' && walletSource.hardware.vendor === 'keystone'
        ? 'keystone'
        : undefined,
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
        canShieldNativeZcash && walletSource.kind === 'software' && bonsaiEnabled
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
