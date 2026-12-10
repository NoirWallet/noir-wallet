import type {
  ConfidentialQuote,
  ConfidentialSignedPayload,
  ConfidentialWithdrawRequest
} from '@/core/transactions/confidential-funding'
import type {
  ConfidentialFundingNetworkConfig,
  IntentsAppFee,
  NoirIntentsReferral,
  NearIntentsViewer
} from '../types'

export type {
  ConfidentialBalance,
  ConfidentialExactOutputQuote,
  ConfidentialOrderAuthChallenge,
  ConfidentialOrderAuthToken,
  ConfidentialPrivateOrder,
  ConfidentialPrivateWithdraw,
  ConfidentialSession,
  ConfidentialStatus
} from '../types'

export interface ConfidentialFundingContext {
  readonly config: ConfidentialFundingNetworkConfig
  readonly nearRpcUrl: string
  readonly rheaAccessToken: string
  readonly historyRequestOrigin: string | undefined
  readonly loadClusterAppFees: (
    read: () => Promise<readonly IntentsAppFee[]>
  ) => Promise<readonly IntentsAppFee[]>
}

export type ConfidentialAuthPayload = Readonly<{
  standard: 'erc191' | 'nep413'
  payload: string
  expiresAt: number
}>

export type ConfidentialQuoteInput = {
  readonly referral: NoirIntentsReferral
  readonly originAsset: string
  readonly destinationAsset: string
  readonly amountRaw: string
  readonly signerId: string
  readonly refundTo?: string
  readonly recipient: string
  readonly depositType: 'ORIGIN_CHAIN' | 'CONFIDENTIAL_INTENTS'
  readonly refundType: 'ORIGIN_CHAIN' | 'CONFIDENTIAL_INTENTS'
  readonly recipientType: 'CONFIDENTIAL_INTENTS' | 'DESTINATION_CHAIN'
  readonly slippageBps: number
  readonly settlement?: 'cluster' | 'onchain-transfer' | 'private-withdrawal'
} & (
  | { readonly dry: true; readonly viewer?: never }
  | {
      readonly dry: false
      readonly refundType: 'CONFIDENTIAL_INTENTS'
      readonly viewer?: NearIntentsViewer | null
    }
  | {
      readonly dry: false
      readonly refundType: 'ORIGIN_CHAIN'
      readonly viewer: NearIntentsViewer | null
    }
)

export type { ConfidentialQuote, ConfidentialSignedPayload, ConfidentialWithdrawRequest }
