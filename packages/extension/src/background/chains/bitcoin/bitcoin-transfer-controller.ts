import {
  bitcoinTransferSigning,
  bindBitcoinDeviceRequest,
  type BitcoinDeviceIdentityReader
} from '@/infrastructure/keyring/multichain/bitcoin-signing-client'
import type { BitcoinSupportedAddressType } from '@/core/chains/bitcoin'
import type { SigningSummary } from '@/core/keyring/domain'
import {
  parseNetworkFeeTier,
  parseTransactionId,
  parseTransactionSegmentId,
  type TransactionAccountScope,
  type TransactionId,
  type TransactionGraph
} from '@/core/transactions/domain'
import {
  parseBitcoinTransferIntent,
  parseBitcoinAddressType,
  parseBitcoinFeeRate,
  bitcoinFeeTargetBlocks,
  bitcoinDiscoveryAccountRoot,
  type ActiveBitcoinDiscoveryContext,
  type BitcoinDiscoveryState
} from '@/infrastructure/chains/bitcoin'
import type {
  BitcoinTransferOrchestrator,
  BitcoinTransferApprovalResult,
  BitcoinTransferSubmission,
  PreparedBitcoinTransferApproval
} from '@/services/chains/bitcoin/bitcoin-transfer-orchestrator'
import type { BitcoinTransferPreparationCoordinator } from '@/services/chains/bitcoin/bitcoin-transfer-preparation-coordinator'
import { accountContextTransition } from '../../account/account-context-transition'
import type { TransactionRepository } from '@/core/transactions/transaction-repository'
import {
  bindTransfer,
  parseTransferBinding,
  validateTransferBinding
} from '../../swap/transfer-binding'

export interface BackgroundBitcoinTransferControllerOptions {
  readonly transactions: Pick<TransactionRepository, 'get'>
  readonly preparation: Pick<BitcoinTransferPreparationCoordinator, 'prepare'>
  readonly orchestrator: Pick<
    BitcoinTransferOrchestrator,
    | 'prepare'
    | 'approve'
    | 'getPendingApproval'
    | 'getExternalSigningRequest'
    | 'submitExternalSignature'
    | 'reject'
    | 'resumeBroadcast'
    | 'cancelAwaitingApprovalsForScope'
    | 'cancelAwaitingApprovalsExceptScope'
    | 'cancelAllAwaitingApprovals'
    | 'cancelExpiredApprovalsForScope'
    | 'clearPendingTransfers'
  >
  readonly loadActiveContext: () => Promise<ActiveBitcoinDiscoveryContext | null>
  readonly scanActive: (
    addressType: BitcoinSupportedAddressType
  ) => Promise<BitcoinDiscoveryState | null>
  readonly getAddressType?: (
    context: ActiveBitcoinDiscoveryContext
  ) => Promise<BitcoinSupportedAddressType>
  readonly requiredConfirmations: number
  readonly readDeviceIdentity?: BitcoinDeviceIdentityReader
  readonly createId?: () => string
}

export interface BackgroundBitcoinTransferReview {
  readonly graph: TransactionGraph
  readonly review: {
    readonly chainId: string
    readonly operation: 'transaction'
    readonly summary: SigningSummary
    readonly payloadFingerprint: {
      readonly algorithm: 'sha256'
      readonly digestHex: string
    }
    readonly expiresAt: number
  }
}

const DEFAULT_ADDRESS_TYPE: BitcoinSupportedAddressType = 'p2wpkh'
function toBackgroundReview(
  value: PreparedBitcoinTransferApproval
): BackgroundBitcoinTransferReview {
  return Object.freeze({
    graph: value.graph,
    review: Object.freeze({
      chainId: value.signing.chainId,
      operation: 'transaction' as const,
      summary: value.signing.summary,
      payloadFingerprint: value.signing.payloadFingerprint,
      expiresAt: value.signing.expiresAt
    })
  })
}

function assertDiscoveryMatchesContext(
  discovery: BitcoinDiscoveryState,
  context: ActiveBitcoinDiscoveryContext
): void {
  if (
    discovery.chainAccount.id !== context.chainAccount.id ||
    discovery.chainAccount.scope.keyDomainId !== context.chainAccount.scope.keyDomainId ||
    discovery.chainAccount.scope.accountId !== context.chainAccount.scope.accountId ||
    discovery.chainAccount.scope.chainId !== context.chainAccount.scope.chainId ||
    discovery.accountIndex !== context.accountIndex
  ) {
    throw new Error('Bitcoin discovery does not match the active Account')
  }
}

export class BackgroundBitcoinTransferController {
  private readonly createId: () => string

  constructor(private readonly options: BackgroundBitcoinTransferControllerOptions) {
    this.createId = options.createId ?? (() => crypto.randomUUID())
  }

  async prepare(
    intentValue: unknown,
    depositBinding?: unknown,
    feeTierValue?: unknown,
    addressTypeValue?: unknown,
    feeRateSatsPerVbyteValue?: unknown,
    executionBinding?: unknown
  ): Promise<BackgroundBitcoinTransferReview> {
    return accountContextTransition.runActiveOperation(async () => {
      const context = await this.requireActiveContext()
      const intent = parseBitcoinTransferIntent(intentValue, context.chainAccount.scope.chainId)
      const binding = parseTransferBinding(depositBinding, executionBinding)
      const feeTier = parseNetworkFeeTier(feeTierValue ?? 'standard')
      const feeRateSatsPerVbyte =
        feeRateSatsPerVbyteValue === undefined
          ? undefined
          : parseBitcoinFeeRate(feeRateSatsPerVbyteValue)
      const addressType =
        addressTypeValue === undefined
          ? ((await this.options.getAddressType?.(context)) ?? DEFAULT_ADDRESS_TYPE)
          : parseBitcoinAddressType(addressTypeValue)
      const signing = bitcoinTransferSigning(context, addressType)
      const discovery = await this.options.scanActive(addressType)
      if (!discovery) throw new Error('Bitcoin discovery did not complete for the active Account')
      assertDiscoveryMatchesContext(discovery, context)
      let protocol
      if (binding) {
        const sender =
          addressType === DEFAULT_ADDRESS_TYPE
            ? context.chainAccount.identity.value
            : discovery.observations.find(
                ({ derived }) =>
                  derived.addressType === addressType &&
                  !derived.change &&
                  derived.addressIndex === 0
              )?.derived.address
        if (!sender || intent.amount.mode !== 'exact')
          throw new Error('A quoted transfer requires a selected account and exact amount')
        protocol = await bindTransfer(binding, context.chainAccount.scope, sender, {
          recipient: intent.recipient,
          assetId: `${context.chainAccount.scope.chainId}/slip44:0`,
          amountRaw: intent.amount.valueSats
        })
      }
      await this.options.orchestrator.cancelExpiredApprovalsForScope(context.chainAccount.scope)
      const id = this.createId()
      const transactionId = parseTransactionId(`transaction:bitcoin:${id}`)
      const segmentId = parseTransactionSegmentId(`segment:bitcoin:${id}`)
      const plan = await this.options.preparation.prepare({
        chainAccount: context.chainAccount,
        accountIndex: context.accountIndex,
        transactionId,
        addressType,
        recipient: intent.recipient,
        amount: intent.amount,
        accountRoot: bitcoinDiscoveryAccountRoot(context),
        ...(feeRateSatsPerVbyteValue === undefined
          ? { feeTargetBlocks: bitcoinFeeTargetBlocks(feeTier) }
          : { feeRateSatsPerVbyte })
      })
      return toBackgroundReview(
        await this.options.orchestrator.prepare({
          chainAccount: context.chainAccount,
          transactionId,
          segmentId,
          prepared: plan.prepared,
          signerAddress: plan.signerAddress,
          changeReservation: plan.changeReservation,
          inputReservation: plan.inputReservation,
          requiredConfirmations: this.options.requiredConfirmations,
          ...signing.execution,
          ...protocol
        })
      )
    })
  }

  async approve(
    transactionIdValue: string,
    payloadFingerprint: string
  ): Promise<BitcoinTransferApprovalResult> {
    return this.approveWithGuard(transactionIdValue, payloadFingerprint)
  }

  async approveForDApp(
    transactionIdValue: string,
    payloadFingerprint: string,
    authorize: (context: ActiveBitcoinDiscoveryContext) => Promise<void>
  ): Promise<BitcoinTransferApprovalResult> {
    return this.approveWithGuard(transactionIdValue, payloadFingerprint, authorize)
  }

  private async validateReview(
    context: ActiveBitcoinDiscoveryContext,
    transactionId: TransactionId
  ) {
    const scope = context.chainAccount.scope
    const { keyDomainId, accountId } = scope
    const graph = await this.options.transactions.get({ keyDomainId, accountId }, transactionId)
    if (!graph) throw new Error('Bitcoin transfer review is unavailable')
    const binding = graph.root.intent?.protocol
    if (binding) await validateTransferBinding(binding, scope, {}, graph)
  }

  private async approveWithGuard(
    transactionIdValue: string,
    payloadFingerprint: string,
    authorize?: (context: ActiveBitcoinDiscoveryContext) => Promise<void>
  ): Promise<BitcoinTransferApprovalResult> {
    const transactionId = parseTransactionId(transactionIdValue)
    return accountContextTransition.runActiveOperation(async () => {
      const context = await this.requireActiveContext()
      await this.validateReview(context, transactionId)
      await authorize?.(context)
      return this.options.orchestrator.approve({
        scope: context.chainAccount.scope,
        transactionId,
        payloadFingerprint
      })
    })
  }

  async getExternalSigningRequest(
    transactionIdValue: string
  ): ReturnType<typeof bindBitcoinDeviceRequest> {
    const transactionId = parseTransactionId(transactionIdValue)
    return accountContextTransition.runActiveOperation(async () => {
      const context = await this.requireActiveHardwareContext()
      await this.validateReview(context, transactionId)
      const request = await this.options.orchestrator.getExternalSigningRequest({
        scope: context.chainAccount.scope,
        transactionId
      })
      return bindBitcoinDeviceRequest(context, request, this.options.readDeviceIdentity)
    })
  }

  async submitExternalSignature(
    transactionIdValue: string,
    payloadFingerprint: string,
    signedPsbtBase64: string,
    authorize?: (context: ActiveBitcoinDiscoveryContext) => Promise<void>
  ): Promise<BitcoinTransferSubmission> {
    const transactionId = parseTransactionId(transactionIdValue)
    return accountContextTransition.runActiveOperation(async () => {
      const context = await this.requireActiveHardwareContext()
      await this.validateReview(context, transactionId)
      await authorize?.(context)
      return this.options.orchestrator.submitExternalSignature({
        scope: context.chainAccount.scope,
        transactionId,
        payloadFingerprint,
        signedPsbtBase64
      })
    })
  }

  async getPendingApproval(
    transactionIdValue: string
  ): Promise<BackgroundBitcoinTransferReview | null> {
    const transactionId = parseTransactionId(transactionIdValue)
    return accountContextTransition.runActiveOperation(async () => {
      const context = await this.requireActiveContext()
      const pending = await this.options.orchestrator.getPendingApproval({
        scope: context.chainAccount.scope,
        transactionId
      })
      return pending ? toBackgroundReview(pending) : null
    })
  }

  async reject(transactionIdValue: string): Promise<TransactionGraph> {
    const transactionId = parseTransactionId(transactionIdValue)
    return accountContextTransition.runActiveOperation(async () => {
      const context = await this.requireActiveContext()
      return this.options.orchestrator.reject({
        scope: context.chainAccount.scope,
        transactionId
      })
    })
  }

  async resumeBroadcast(transactionIdValue: string): Promise<BitcoinTransferSubmission> {
    const transactionId = parseTransactionId(transactionIdValue)
    return accountContextTransition.runActiveOperation(async () => {
      const context = await this.requireActiveContext()
      return this.options.orchestrator.resumeBroadcast({
        scope: context.chainAccount.scope,
        transactionId
      })
    })
  }

  cancelAwaitingApprovalsForScope(scope: TransactionAccountScope): Promise<number> {
    return this.options.orchestrator.cancelAwaitingApprovalsForScope(scope)
  }

  cancelAwaitingApprovalsExceptScope(scope: TransactionAccountScope): Promise<number> {
    return this.options.orchestrator.cancelAwaitingApprovalsExceptScope(scope)
  }

  clearPendingTransfers(): Promise<number> {
    return this.options.orchestrator.clearPendingTransfers()
  }

  cancelAllAwaitingApprovals(): Promise<number> {
    return this.options.orchestrator.cancelAllAwaitingApprovals()
  }

  private async requireActiveContext(): Promise<ActiveBitcoinDiscoveryContext> {
    const context = await this.options.loadActiveContext()
    if (!context) throw new Error('The active Account has no Bitcoin ChainAccount')
    return context
  }

  private async requireActiveHardwareContext(): Promise<ActiveBitcoinDiscoveryContext> {
    const context = await this.requireActiveContext()
    if (!bitcoinTransferSigning(context).interactionRequired) {
      throw new Error('The active Wallet is not a Bitcoin-capable hardware Wallet')
    }
    return context
  }
}
