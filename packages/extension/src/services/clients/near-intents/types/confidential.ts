import type { ConfidentialQuote } from '@/core/transactions/confidential-funding'

export interface ConfidentialFundingNetworkConfig {
  readonly oneClickApiUrl: string
  readonly rheaSwapApiUrl: string
}

export interface ConfidentialSession {
  readonly accessToken: string
  readonly refreshToken: string
  readonly expiresAt: number
  readonly refreshExpiresAt: number
  readonly signerId?: string
}

export interface ConfidentialBalance {
  readonly tokenId: string
  readonly available: string
  readonly source: string
}

export interface ConfidentialStatus {
  readonly status: string
  readonly transactionHash?: string
  readonly errorStatus?: string
  readonly amountOutRaw?: string
  readonly settledAmountOutRaw?: string
  readonly depositedAmountRaw?: string
}

export interface ConfidentialExactOutputQuote extends ConfidentialQuote {
  readonly minimumInputRaw: string
  readonly expiresAt: number
}

export interface ConfidentialPrivateWithdraw {
  readonly sequence?: number
  readonly transactionType: string
  readonly executionType?: string
  readonly amount: string
  readonly depositAddress: string
  readonly destinationAddress: string
  readonly destinationChain: string
  readonly token: string
  readonly status: string
  readonly scheduledAt?: number
  readonly deadline?: number
  readonly errorStatus?: string
  readonly intentHash?: string
  readonly transactionHash?: string
}

export interface ConfidentialPrivateOrder {
  readonly orderId: string
  readonly signerId: string
  readonly status: string
  readonly mode?: string
  readonly fromAmount?: string
  readonly fromChain?: string
  readonly fromToken?: string
  readonly transactions: readonly ConfidentialPrivateWithdraw[]
}

export interface ConfidentialOrderAuthChallenge {
  readonly challengeId: string
  readonly expiresAt: string
  readonly chainFamily: 'evm'
  readonly chainId: string
  readonly walletAddress: string
  readonly identityKey: string
  readonly principalType: 'wallet' | 'mca'
  readonly queryAddress: string
  readonly mcaAccountId: string | null
  readonly signingMethod: 'personal_sign'
  readonly message: string
}

export interface ConfidentialOrderAuthToken {
  readonly token: string
  readonly expiresAt: string
  readonly queryAddress: string
  readonly principalType: 'wallet' | 'mca'
  readonly mcaAccountId: string | null
}
