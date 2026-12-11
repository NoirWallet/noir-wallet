import type { AccountContextPorts, AccountNetworksCatalog } from '@/ports/runtime/account-context'
import {
  parseRheaSwapTransactionBinding,
  type RheaSwapTransactionBinding
} from '@/core/transactions/domain'
import { useWalletStore } from '@/store/wallet-store'
import type { Network } from '@/types/wallet'
import { quoteBestSwap } from '@/services/swap/quote/runtime'
import { readBackgroundRheaSwapCatalog } from '@/services/swap/providers/rhea/factory'
import type { RheaSwapEvmSignatureCoordinator } from '@/services/swap/providers/rhea/evm-signature'
import type { RheaSwapNearCoordinator } from '@/services/swap/providers/rhea/near'
import type { RheaSwapService } from '@/services/swap/providers/rhea/service'
import type { RheaSwapSolanaCoordinator } from '@/services/swap/providers/rhea/solana'
import type { PrivateQuotePurpose } from '@/services/swap/providers/rhea/model'
import type { BackgroundSwapService } from './runtime'
import { quoteAccountSwap, resolveAccountSwapQuote } from './account-quote'

const RHEA_UNAVAILABLE = 'RHEA Swap is unavailable in this build or network'
const SOLANA_UNAVAILABLE = 'RHEA Swap Solana execution is unavailable in this build'
const NEAR_UNAVAILABLE = 'RHEA Swap NEAR execution is unavailable in this build'

export interface RheaSwapOperationDeps {
  readonly rheaSwapService: RheaSwapService | null
  readonly rheaSwapEvmSignatureCoordinator: RheaSwapEvmSignatureCoordinator | null
  readonly getSolanaCoordinator: () => RheaSwapSolanaCoordinator | null
  readonly getNearCoordinator: () => RheaSwapNearCoordinator | null
  readonly requireCurrentPrivateSwapQuote: BackgroundSwapService['requireCurrentPrivateSwapQuote']
  readonly runActiveOperation: AccountContextPorts['runActiveOperation']
  readonly readAccountCatalog: () => Promise<AccountNetworksCatalog | null>
  readonly runtimeNetworkReady: Promise<Network>
  readonly getConfidentialFundingCoordinator: () => Parameters<
    typeof quoteBestSwap
  >[0]['nativeNearIntents']
}

export function createRheaSwapOperations(deps: RheaSwapOperationDeps) {
  function requireRhea(): {
    service: RheaSwapService
    evm: RheaSwapEvmSignatureCoordinator
  } | null {
    const service = deps.rheaSwapService
    const evm = deps.rheaSwapEvmSignatureCoordinator
    if (!service || !evm) return null
    return { service, evm }
  }

  function unavailable(message: string): Promise<never> {
    return Promise.reject(new Error(message))
  }

  function runScopedSwap<T>(
    quoteHandle: string,
    action: () => Promise<T>,
    executionMode?: 'main' | 'private',
    binding?: RheaSwapTransactionBinding
  ): Promise<T> {
    return deps.runActiveOperation(async () => {
      await deps.requireCurrentPrivateSwapQuote(quoteHandle, executionMode, binding)
      return action()
    })
  }

  return {
    readTokens(input: {
      readonly direction: 'from' | 'cross-chain-to'
      readonly tokenListChainIds: readonly number[]
      readonly refresh: boolean
    }) {
      if (!requireRhea()) return unavailable(RHEA_UNAVAILABLE)
      return readBackgroundRheaSwapCatalog(input)
    },
    quote(request: unknown, purpose: PrivateQuotePurpose | undefined, zcashFundingSource: unknown) {
      const required = requireRhea()
      if (!required) return unavailable(RHEA_UNAVAILABLE)
      return quoteAccountSwap({
        request,
        purpose,
        zcashFundingSource,
        readCatalog: deps.readAccountCatalog,
        runActiveOperation: deps.runActiveOperation,
        service: required.service
      })
    },
    quoteBest(message: Readonly<Record<string, unknown>>) {
      const required = requireRhea()
      if (!required) return unavailable(RHEA_UNAVAILABLE)
      const { service } = required
      return deps.runActiveOperation(async () => {
        const wallet = useWalletStore.getState()
        return quoteBestSwap({
          message,
          network: await deps.runtimeNetworkReady,
          activeAccount:
            wallet.currentWalletId && wallet.currentAccountId
              ? { walletId: wallet.currentWalletId, accountId: wallet.currentAccountId }
              : null,
          quoteRhea: async (request, purpose, zcashFundingSource) =>
            resolveAccountSwapQuote({
              request,
              purpose,
              zcashFundingSource,
              catalog: await deps.readAccountCatalog(),
              service
            }),
          discardRhea: quoteHandle => service.discard(quoteHandle),
          nativeNearIntents: deps.getConfidentialFundingCoordinator()
        })
      })
    },
    selectRoute(quoteHandle: string, routeIndex: number) {
      const required = requireRhea()
      if (!required) return unavailable(RHEA_UNAVAILABLE)
      return runScopedSwap(quoteHandle, () => required.service.selectRoute(quoteHandle, routeIndex))
    },
    prepare(quoteHandle: string) {
      const required = requireRhea()
      if (!required) return unavailable(RHEA_UNAVAILABLE)
      return runScopedSwap(quoteHandle, () => required.service.prepare(quoteHandle))
    },
    readEvmPlan(quoteHandle: string) {
      const required = requireRhea()
      if (!required) return unavailable(RHEA_UNAVAILABLE)
      return runScopedSwap(quoteHandle, () => required.service.readEvmTransactionPlan(quoteHandle))
    },
    readEvmSignaturePlan(quoteHandle: string) {
      const required = requireRhea()
      if (!required) return unavailable(RHEA_UNAVAILABLE)
      return runScopedSwap(quoteHandle, () => required.evm.readPlan(quoteHandle))
    },
    prepareEvmSignature(quoteHandle: string, binding: unknown, executionMode: unknown) {
      const required = requireRhea()
      if (!required) return unavailable(RHEA_UNAVAILABLE)
      return Promise.resolve(binding)
        .then(value => parseRheaSwapTransactionBinding(value))
        .then(parsed =>
          runScopedSwap(
            quoteHandle,
            () => required.evm.prepare(quoteHandle, binding, executionMode),
            executionMode as 'main' | 'private' | undefined,
            parsed
          )
        )
    },
    confirmEvmSignature(quoteHandle: string, payloadFingerprint: string) {
      const required = requireRhea()
      if (!required) return unavailable(RHEA_UNAVAILABLE)
      return runScopedSwap(quoteHandle, () => required.evm.confirm(quoteHandle, payloadFingerprint))
    },
    cancelEvmSignature(quoteHandle: string) {
      const required = requireRhea()
      if (!required) return unavailable(RHEA_UNAVAILABLE)
      return deps
        .runActiveOperation(() => required.evm.cancel(quoteHandle))
        .then(() => Object.freeze({ success: true }))
    },
    prepareSolana(quoteHandle: string, binding: unknown) {
      const required = requireRhea()
      if (!required) return unavailable(RHEA_UNAVAILABLE)
      const coordinator = deps.getSolanaCoordinator()
      if (!coordinator) return unavailable(SOLANA_UNAVAILABLE)
      return deps.runActiveOperation(() => coordinator.prepare(quoteHandle, binding))
    },
    confirmSolana(quoteHandle: string, payloadFingerprint: string) {
      const required = requireRhea()
      if (!required) return unavailable(RHEA_UNAVAILABLE)
      const coordinator = deps.getSolanaCoordinator()
      if (!coordinator) return unavailable(SOLANA_UNAVAILABLE)
      return deps.runActiveOperation(() => coordinator.confirm(quoteHandle, payloadFingerprint))
    },
    cancelSolana(quoteHandle: string) {
      const required = requireRhea()
      if (!required) return unavailable(RHEA_UNAVAILABLE)
      const coordinator = deps.getSolanaCoordinator()
      if (!coordinator) return unavailable(SOLANA_UNAVAILABLE)
      return deps
        .runActiveOperation(() => coordinator.cancel(quoteHandle))
        .then(() => Object.freeze({ success: true }))
    },
    readNearNativeHold(quoteHandle: string, sender: string) {
      const required = requireRhea()
      if (!required) return unavailable(RHEA_UNAVAILABLE)
      const coordinator = deps.getNearCoordinator()
      if (!coordinator) return unavailable(NEAR_UNAVAILABLE)
      return deps.runActiveOperation(async () => {
        const holdRaw = await coordinator.readNearDirectNativeHold(quoteHandle, sender)
        return Object.freeze({ holdRaw })
      })
    },
    readNearNetworkFee(quoteHandle: string, sender: string) {
      const required = requireRhea()
      if (!required) return unavailable(RHEA_UNAVAILABLE)
      const coordinator = deps.getNearCoordinator()
      if (!coordinator) return unavailable(NEAR_UNAVAILABLE)
      return deps.runActiveOperation(async () => {
        const networkFeeRaw = await coordinator.readNearDirectNetworkFee(quoteHandle, sender)
        return Object.freeze({ networkFeeRaw })
      })
    },
    prepareNear(quoteHandle: string, binding: unknown) {
      const required = requireRhea()
      if (!required) return unavailable(RHEA_UNAVAILABLE)
      const coordinator = deps.getNearCoordinator()
      if (!coordinator) return unavailable(NEAR_UNAVAILABLE)
      return deps.runActiveOperation(() => coordinator.prepare(quoteHandle, binding))
    },
    confirmNear(quoteHandle: string, payloadFingerprint: string) {
      const required = requireRhea()
      if (!required) return unavailable(RHEA_UNAVAILABLE)
      const coordinator = deps.getNearCoordinator()
      if (!coordinator) return unavailable(NEAR_UNAVAILABLE)
      return deps.runActiveOperation(() => coordinator.confirm(quoteHandle, payloadFingerprint))
    },
    cancelNear(quoteHandle: string) {
      const required = requireRhea()
      if (!required) return unavailable(RHEA_UNAVAILABLE)
      const coordinator = deps.getNearCoordinator()
      if (!coordinator) return unavailable(NEAR_UNAVAILABLE)
      return deps
        .runActiveOperation(() => coordinator.cancel(quoteHandle))
        .then(() => Object.freeze({ success: true }))
    },
    recordSubmission(quoteHandle: string, sourceHash: string) {
      const required = requireRhea()
      if (!required) return unavailable(RHEA_UNAVAILABLE)
      return required.service.recordTransactionSubmission(quoteHandle, sourceHash)
    },
    reportSubmission(quoteHandle: string) {
      const required = requireRhea()
      if (!required) return unavailable(RHEA_UNAVAILABLE)
      return required.service.reportSubmission(quoteHandle)
    },
    getOrderStatus(quoteHandle: string) {
      const required = requireRhea()
      if (!required) return unavailable(RHEA_UNAVAILABLE)
      return required.service.getOrderStatus(quoteHandle)
    },
    discard(quoteHandle: string) {
      const required = requireRhea()
      if (!required) return unavailable(RHEA_UNAVAILABLE)
      return required.service.discard(quoteHandle)
    }
  }
}

export type RheaSwapOperations = ReturnType<typeof createRheaSwapOperations>
