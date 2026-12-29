import type { ChainDefinition } from '@/core/chains/registry'
import type { ChainFeatureFlagValue } from '@/config/multichain-feature-flags'
import { isNewWalletFamilyEnabled } from '@/core/chains/feature-runtime-policy'
import { parseSolanaPublicKey } from '@/core/chains/solana'
import type { PortfolioAssetView, PortfolioReadModel } from '@/core/portfolio'
import type { SwapToken } from '@/core/chains/swap-token-catalog'
import { isDeprecatedIntentsToken } from '@/core/chains/intents-assets'
import { resolveShieldSolanaAsset } from '@/services/tokens/intents-wallet-assets'
import type { Network } from '@/types'
import type { AccountNetworksView } from '@/services/account/account-networks-client'
import { getAssetDomainRaw } from '@/services/portfolio/asset-domains'
import { isAmountDraft, parsePositiveDisplayUnitAmount } from '@/lib/number-format'
import { getShieldTransferChainIds } from './transfer'

// Leave room for the transfer fee and keep the Solana address rent-exempt.
export const SOLANA_SHIELD_DEPOSIT_SOL_RESERVE_LAMPORTS = 10_000_000n

export interface SolanaShieldDepositAsset {
  readonly asset: PortfolioAssetView
  readonly chain: ChainDefinition
  readonly token: SwapToken
  readonly native: boolean
}

/**
 * SOL and Solana USDC on the account's public Solana address can go straight into Shield:
 * the wallet pays a one-time 1Click deposit address whose refunds return to the same address.
 * Shield signs with the account's EVM identity, so the account also needs EVM Shield support.
 */
export function canShieldSolanaFromPublic(
  account: AccountNetworksView | null,
  network: Network,
  enabledFlags: readonly ChainFeatureFlagValue[]
): boolean {
  return (
    network === 'mainnet' &&
    account?.walletSource.kind === 'software' &&
    isNewWalletFamilyEnabled('solana', enabledFlags) &&
    getShieldTransferChainIds(account, true).length > 0
  )
}

export function solanaShieldRefundAddress(
  account: AccountNetworksView | null,
  chainId: string
): string | null {
  const view = account?.networks.find(item => item.chain.id === chainId)
  if (view?.chain.family !== 'solana') return null
  const address = view.addresses.find(item => item.preferredForReceive)?.value
  if (!address) return null
  try {
    parseSolanaPublicKey(address)
    return address
  } catch {
    return null
  }
}

export function listSolanaShieldDepositAssets(
  model: PortfolioReadModel | null,
  catalog: readonly SwapToken[],
  network: Network
): readonly SolanaShieldDepositAsset[] {
  if (!model) return []
  const rows: SolanaShieldDepositAsset[] = []
  const seen = new Set<string>()
  for (const token of catalog) {
    const descriptor = isDeprecatedIntentsToken(token)
      ? null
      : resolveShieldSolanaAsset(token, network)
    if (!descriptor || seen.has(descriptor.assetId)) continue
    const chain = model.chains.find(item => item.chain.id === descriptor.chainId)
    const asset = chain?.assets.find(item => item.asset.id === descriptor.assetId)
    if (
      !chain ||
      !asset ||
      chain.chain.family !== 'solana' ||
      chain.chain.capabilities.transaction.status !== 'available' ||
      asset.metadata.decimals !== token.decimals
    )
      continue
    seen.add(descriptor.assetId)
    rows.push({ asset, chain: chain.chain, token, native: descriptor.kind === 'native' })
  }
  return rows
}

/** Largest amount the form offers; SOL keeps a reserve for the fee and rent. */
export function solanaShieldDepositMaximumRaw(item: SolanaShieldDepositAsset): bigint {
  const publicRaw = getAssetDomainRaw(item.asset, 'public')
  const availableRaw = item.asset.balance.availableRaw
  if (publicRaw == null || availableRaw == null) return 0n
  const spendable =
    BigInt(availableRaw) < BigInt(publicRaw) ? BigInt(availableRaw) : BigInt(publicRaw)
  const maximum = item.native ? spendable - SOLANA_SHIELD_DEPOSIT_SOL_RESERVE_LAMPORTS : spendable
  return maximum > 0n ? maximum : 0n
}

export function solanaShieldDepositAmount(item: SolanaShieldDepositAsset, amount: string) {
  const maximumRaw = solanaShieldDepositMaximumRaw(item)
  const { decimals } = item.asset.metadata
  const raw = parsePositiveDisplayUnitAmount(amount, decimals)
  const error = !isAmountDraft(amount, decimals)
    ? 'swap.invalidAmount'
    : raw && BigInt(raw) > maximumRaw
      ? item.native
        ? 'transaction.exceedsAfterReserve'
        : 'transaction.exceedsBalance'
      : null
  return { maximumRaw, amountRaw: error ? null : raw, error } as const
}
