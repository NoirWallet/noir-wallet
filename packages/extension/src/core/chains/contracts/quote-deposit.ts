import type { ExecutionMode } from '@/core/accounts/execution-identity'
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

export type WalletOwnedQuoteAsset = Readonly<
  | (WalletOwnedQuoteAssetBase & { readonly family: 'evm' })
  | (WalletOwnedQuoteAssetBase & { readonly family: 'solana' })
  | (WalletOwnedQuoteAssetBase & { readonly family: 'near' })
  | (WalletOwnedQuoteAssetBase & {
      readonly family: 'bitcoin'
      readonly bitcoinAddressType: BitcoinSupportedAddressType
    })
>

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
