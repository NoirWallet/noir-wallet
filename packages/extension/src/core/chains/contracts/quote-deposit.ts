import type { ExecutionMode } from '@/core/accounts/execution-identity'
import type { AdapterFamily, CHAIN_FAMILY_POLICY } from '@/config/multichain-feature-flags'
import type { BitcoinSupportedAddressType } from '@/core/chains/bitcoin'
import type { PortfolioAssetView, PortfolioChainView } from '@/core/portfolio'
import type {
  NearIntentsTransactionBinding,
  NetworkFeeTier,
  RheaSwapTransactionBinding
} from '@/core/transactions/domain'

interface WalletOwnedQuoteAssetBase {
  readonly sourceAssetId: string
  readonly asset: PortfolioAssetView
  readonly networkFeeAsset: PortfolioAssetView
  readonly chain: PortfolioChainView
  readonly refundAddress: string
}

type QuoteDepositFamily = {
  [Family in AdapterFamily]: (typeof CHAIN_FAMILY_POLICY)[Family] extends { quoteDeposit: true }
    ? Family
    : never
}[AdapterFamily]

export type WalletOwnedQuoteAsset = {
  [Family in QuoteDepositFamily]: WalletOwnedQuoteAssetBase & {
    readonly family: Family
  } & (Family extends 'bitcoin'
      ? { readonly bitcoinAddressType: BitcoinSupportedAddressType }
      : unknown)
}[QuoteDepositFamily]

export interface QuoteFundingInput {
  readonly source: WalletOwnedQuoteAsset
  readonly depositAddress: string
  readonly feeTier?: NetworkFeeTier
  readonly executionMode?: ExecutionMode
  readonly stationPaysGas?: boolean
}

export interface QuoteDepositInput extends QuoteFundingInput {
  readonly amountRaw: string
  readonly nearIntentsBinding?: NearIntentsTransactionBinding
  readonly rheaSwapBinding?: RheaSwapTransactionBinding
}
