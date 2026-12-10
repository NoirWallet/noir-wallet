import type { IntentsAppFee } from '../types'
import type {
  ConfidentialSignedPayload,
  ConfidentialWithdrawRequest
} from '@/core/transactions/confidential-funding'
import { getBalances } from './balances'
import { createOrderAuthChallenge, authenticateOrderChallenge } from './history'
import { generateIntent, submitIntent } from './intent'
import { getPrivateOrderDetails, getPrivateOrders, submitWithdraws } from './orders'
import { quote, quoteExactOutput, quoteFlexibleDeposit } from './quote'
import { authenticate, createAuthPayload, refresh } from './session'
import { getStatus } from './status'
import type {
  ConfidentialBalance,
  ConfidentialExactOutputQuote,
  ConfidentialFundingContext,
  ConfidentialOrderAuthChallenge,
  ConfidentialOrderAuthToken,
  ConfidentialPrivateOrder,
  ConfidentialQuoteInput,
  ConfidentialSession,
  ConfidentialStatus
} from './types'

export { ConfidentialFundingApiError } from './api'
export { CONFIDENTIAL_QUOTED_FEE_UNREPRESENTABLE_ERROR } from './constants'
import { ONE_CLICK_API_URL, RHEA_SWAP_API_BASE } from '../constants'
export { readConfidentialQuoteAppFees, confidentialQuoteAppFeeUnrepresentable } from './quote'
export { parseConfidentialNearIntentsStatus } from './status'

export class ConfidentialFundingApi {
  constructor(
    private readonly nearRpcUrl: string,
    private readonly rheaAccessToken: string,
    private readonly historyRequestOrigin: string | undefined = globalThis.location?.origin,
    private readonly loadClusterAppFees: (
      read: () => Promise<readonly IntentsAppFee[]>
    ) => Promise<readonly IntentsAppFee[]> = read => read()
  ) {}

  private context(): ConfidentialFundingContext {
    return {
      config: {
        oneClickApiUrl: ONE_CLICK_API_URL,
        rheaSwapApiUrl: RHEA_SWAP_API_BASE
      },
      nearRpcUrl: this.nearRpcUrl,
      rheaAccessToken: this.rheaAccessToken,
      historyRequestOrigin: this.historyRequestOrigin,
      loadClusterAppFees: this.loadClusterAppFees
    }
  }

  submitWithdraws(
    request: ConfidentialWithdrawRequest,
    signerChainFamily: 'evm' | 'near' = 'evm'
  ): Promise<Readonly<{ orderId: string }>> {
    return submitWithdraws(this.context(), request, signerChainFamily)
  }

  getPrivateOrders(input: {
    readonly walletToken: string
    readonly signerId: string
    readonly limit?: number
    readonly offset?: number
  }): Promise<Readonly<{ orders: readonly ConfidentialPrivateOrder[]; hasNextPage: boolean }>> {
    return getPrivateOrders(this.context(), input)
  }

  getPrivateOrderDetails(input: {
    readonly walletToken: string
    readonly orderIds: readonly string[]
  }): Promise<readonly ConfidentialPrivateOrder[]> {
    return getPrivateOrderDetails(this.context(), input)
  }

  createOrderAuthChallenge(input: {
    readonly walletAddress: string
    readonly chainId: string
    readonly identityKey?: string
    readonly mcaAccountId?: string
  }): Promise<ConfidentialOrderAuthChallenge> {
    return createOrderAuthChallenge(this.context(), input)
  }

  authenticateOrderChallenge(
    challenge: ConfidentialOrderAuthChallenge,
    signed: ConfidentialSignedPayload
  ): Promise<ConfidentialOrderAuthToken> {
    return authenticateOrderChallenge(this.context(), challenge, signed)
  }

  createAuthPayload(
    signerId: string,
    signerChainFamily: 'evm' | 'near' = 'evm'
  ): ReturnType<typeof createAuthPayload> {
    return createAuthPayload(this.context(), signerId, signerChainFamily)
  }

  authenticate(signedData: ConfidentialSignedPayload): Promise<ConfidentialSession> {
    return authenticate(this.context(), signedData)
  }

  refresh(session: ConfidentialSession): Promise<ConfidentialSession> {
    return refresh(this.context(), session)
  }

  getBalances(accessToken: string): Promise<readonly ConfidentialBalance[]> {
    return getBalances(accessToken)
  }

  quote(input: ConfidentialQuoteInput, signal?: AbortSignal) {
    return quote(this.context(), input, signal)
  }

  quoteFlexibleDeposit(
    input: Parameters<typeof quoteFlexibleDeposit>[1]
  ): ReturnType<typeof quoteFlexibleDeposit> {
    return quoteFlexibleDeposit(this.context(), input)
  }

  quoteExactOutput(
    input: Parameters<typeof quoteExactOutput>[1]
  ): Promise<ConfidentialExactOutputQuote> {
    return quoteExactOutput(this.context(), input)
  }

  generateIntent(input: Parameters<typeof generateIntent>[1]): ReturnType<typeof generateIntent> {
    return generateIntent(this.context(), input)
  }

  submitIntent(
    signedData: ConfidentialSignedPayload,
    accessToken: string
  ): ReturnType<typeof submitIntent> {
    return submitIntent(this.context(), signedData, accessToken)
  }

  getStatus(depositAddress: string, chainId: string): Promise<ConfidentialStatus> {
    return getStatus(this.context(), depositAddress, chainId)
  }
}
