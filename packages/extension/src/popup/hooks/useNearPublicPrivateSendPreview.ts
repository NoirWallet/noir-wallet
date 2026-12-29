import type { PortfolioAssetView, PortfolioChainView } from '@/core/portfolio'
import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import { usePublicPrivateSendPreview } from './usePublicPrivateSendPreview'
import { usePortfolioSnapshot } from '@/popup/hooks/usePortfolioSnapshot'
import type { ActiveAccountIdentity } from '@/core/accounts/active-account-identity'
import { createPublicPrivateSendPreviewKey } from '@/services/workflows/send-privately'
import { isRheaSwapQuoteFresh } from '@/services/swap/swap-page-model'
import { useSettingsStore } from '@/store/settings-store'
import { useSwapPreferences } from '@/store/swap-store'
import { useWalletStore } from '@/store/wallet-store'

export function useNearPublicPrivateSendPreview({
  active,
  accountScope,
  asset,
  chain,
  sender,
  recipient,
  amount,
  amountRaw,
  spendable
}: {
  readonly active: boolean
  readonly accountScope: ActiveAccountIdentity | null
  readonly asset: PortfolioAssetView
  readonly chain: PortfolioChainView
  readonly sender: string
  readonly recipient: string
  readonly amount: string
  readonly amountRaw: string | null
  readonly spendable: boolean
}) {
  const walletId = accountScope?.walletId ?? null
  const accountId = accountScope?.accountId ?? null
  const network = useWalletStore(state => state.currentNetwork)
  const slippage = useSwapPreferences(state => state.slippage)
  const quoteMode = useSwapPreferences(state => state.quoteMode)
  const endpointKey = useSettingsStore(state =>
    getChainEndpointRuntimeKey(state.chainEndpointSettings)
  )
  const portfolio = usePortfolioSnapshot(walletId, accountId, {
    enabled: active,
    autoRefresh: false,
    refreshConfidential: false
  }).model
  const portfolioReady = Boolean(
    portfolio &&
    walletId &&
    accountId &&
    portfolio.scope.keyDomainId === walletId &&
    portfolio.scope.accountId === accountId
  )
  const inputs = {
    network,
    walletId: walletId ?? '',
    accountId: accountId ?? '',
    endpointKey,
    portfolioWalletId: portfolio?.scope.keyDomainId ?? '',
    portfolioAccountId: portfolio?.scope.accountId ?? '',
    assetId: asset.asset.id,
    assetReference: asset.asset.reference,
    assetDecimals: asset.metadata.decimals,
    chainId: chain.chain.id,
    sender,
    recipient,
    amountRaw: amountRaw ?? '',
    amount,
    slippage,
    quoteMode,
    feeSelectionKey: '',
    portfolio,
    chain,
    asset
  }
  const previewKey =
    active &&
    network === 'mainnet' &&
    chain.chain.id === 'near:mainnet' &&
    portfolioReady &&
    Boolean(sender && recipient && spendable && amountRaw && walletId && accountId)
      ? createPublicPrivateSendPreviewKey(inputs)
      : null
  const state = usePublicPrivateSendPreview(inputs, previewKey)
  const { preview } = state
  const ready = Boolean(
    previewKey &&
    preview?.key === previewKey &&
    preview.quote.recipient === recipient &&
    preview.sourceAmountRaw === amountRaw &&
    isRheaSwapQuoteFresh(preview.quote)
  )

  return { ...state, ready }
}
