import { parseAssetId } from '@/core/chains/registry'
import { parseDisplayUnitAmount } from '@/lib/number-format'
import type { AccountContextPorts, AccountNetworksCatalog } from '@/ports/runtime/account-context'
import type { SwapEvmTransferRouter } from '@/ports/runtime/evm-transfer'
import { isNoirPublicConfidentialTransferReferral } from '@/services/clients/near-intents/validate'
import type { RheaSwapQuoteView } from '@/services/swap/providers/rhea'
import type { RheaSwapService } from '@/services/swap/providers/rhea/service'
import {
  parseRheaSwapQuoteRequest,
  toRheaSwapProtocolRequest
} from '@/services/swap/providers/rhea/model'
import type { SwapApprovalContinuation } from '@/services/swap/types/continuation'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import {
  clearSwapApprovalContinuation,
  continueSwapAfterApproval,
  readSwapApprovalContinuation,
  saveSwapApprovalContinuation
} from './approval-continuation'
import type { BackgroundSwapService } from '../runtime'

export interface SwapApprovalContinuationActionDeps {
  readonly getEvmTransferRouter: () => SwapEvmTransferRouter | null
  readonly readAccountCatalog: () => Promise<AccountNetworksCatalog | null>
  readonly runActiveOperation: AccountContextPorts['runActiveOperation']
  readonly requireCurrentPrivateSwapQuote: BackgroundSwapService['requireCurrentPrivateSwapQuote']
  readonly rheaSwapService: RheaSwapService | null
}

export function createSwapApprovalContinuationActions(deps: SwapApprovalContinuationActionDeps) {
  async function readActive() {
    await rehydrateWalletStore()
    const state = useWalletStore.getState()
    const catalog = await deps.readAccountCatalog()
    const account = catalog?.accounts.find(candidate => candidate.active)
    return {
      network: state.currentNetwork,
      walletId: account?.walletId ?? null,
      accountId: account?.accountId ?? null
    }
  }

  function readRouter(): SwapEvmTransferRouter | null {
    return deps.getEvmTransferRouter()
  }

  async function verifyContinuationQuote(
    record: SwapApprovalContinuation
  ): Promise<RheaSwapQuoteView | null> {
    const quoteHandle = record.quoteHandle
    const quoteRequestKey = record.quoteRequestKey
    const service = deps.rheaSwapService
    if (!quoteHandle || !quoteRequestKey || !service) return null
    return deps.runActiveOperation(async () => {
      try {
        await deps.requireCurrentPrivateSwapQuote(quoteHandle, record.sourceMode)
        const { request, scope } = await service.readQuoteSecurityContext(quoteHandle)
        const requestKey: unknown = JSON.parse(quoteRequestKey)
        if (
          !Array.isArray(requestKey) ||
          requestKey.length !== 4 ||
          requestKey[0] !== record.sourceAssetId ||
          requestKey[1] !== record.destinationAssetId ||
          JSON.stringify(
            toRheaSwapProtocolRequest(
              parseRheaSwapQuoteRequest(requestKey[3]),
              isNoirPublicConfidentialTransferReferral(request.extensions?.referral)
                ? scope?.purpose
                : undefined
            )
          ) !== JSON.stringify(request)
        )
          return null
        const source = parseAssetId(record.sourceAssetId)
        if (
          typeof request.tokenIn.decimals !== 'number' ||
          request.fromChain !== record.chainId.slice('eip155:'.length) ||
          request.sender.toLowerCase() !== record.owner.toLowerCase() ||
          request.recipient?.toLowerCase() !== record.recipientAddress.toLowerCase() ||
          request.tokenIn.address.toLowerCase() !== record.token.toLowerCase() ||
          request.amountIn !== parseDisplayUnitAmount(record.amountIn, request.tokenIn.decimals) ||
          source.chainId !== record.chainId ||
          source.namespace !== 'erc20' ||
          source.reference.toLowerCase() !== record.token.toLowerCase()
        )
          return null
        let approval
        try {
          approval = (await service.readEvmTransactionPlan(quoteHandle)).approval
        } catch {
          approval = (await service.readEvmSignaturePlan(quoteHandle)).approval
        }
        if (
          !approval ||
          approval.transaction.to.toLowerCase() !== record.token.toLowerCase() ||
          approval.spender.toLowerCase() !== record.spender.toLowerCase() ||
          approval.amountRaw !== record.amountRaw
        )
          return null
        return service.readQuoteView(quoteHandle)
      } catch {
        return null
      }
    })
  }

  return {
    save(input: unknown) {
      const router = readRouter()
      if (!router) return Promise.reject(new Error('EVM transfer is unavailable'))
      return saveSwapApprovalContinuation(input, router, readActive)
    },
    get(transactionId: string) {
      return readSwapApprovalContinuation(transactionId, readActive)
    },
    continue(transactionId: string) {
      const router = readRouter()
      if (!router) return Promise.reject(new Error('EVM transfer is unavailable'))
      return continueSwapAfterApproval(transactionId, router, readActive, verifyContinuationQuote)
    },
    clear(transactionId: string) {
      return clearSwapApprovalContinuation(transactionId)
    }
  }
}

export type SwapApprovalContinuationActions = ReturnType<
  typeof createSwapApprovalContinuationActions
>
