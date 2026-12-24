import type { ChainId } from '@/core/chains/domain'
import type { DisplayedErc20Metadata } from '@/core/chains/evm/displayed-erc20-metadata'
import { getEvmExecutionCapabilities } from '@/core/chains/evm/execution-capability'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { isErc20ApproveCalldata } from '@/infrastructure/chains/evm/evm-contract-call-classification'
import {
  createEvmTransferSigning,
  type transactionInteraction,
  type EvmSigningSources,
  type EvmTransferExecutionMode
} from '@/infrastructure/keyring/evm-transfer-signing'
export type { EvmTransferExecutionMode } from '@/infrastructure/keyring/evm-transfer-signing'
import type { SigningSummary } from '@/core/keyring/domain'
import {
  parseTransactionId,
  parseTransactionSegmentId,
  type TransactionAccountScope,
  type TransactionProtocolBinding,
  type TransactionGraph
} from '@/core/transactions/domain'
import {
  parseEvmContractCallIntent,
  parseEvmFeeSelection,
  parseEvmTransferIntent,
  type EvmTransferIntent,
  type EvmContractCallIntent,
  type EvmFeeSelection,
  type EvmReviewedFeeBudget,
  type EvmFeeEstimate,
  type EvmNonceRecoveryState,
  type ActiveEvmPortfolioContext,
  type AwaitingExternalSignatureEvmTransfer,
  type EvmExternalSigningRequest,
  type PeaEvmExecutionAccount,
  type EvmTransferOrchestrator,
  type EvmTransferApprovalResult,
  type EvmTransferSubmission,
  type PreparedEvmTransferApproval,
  parseEvmAccountBinding
} from '@/infrastructure/chains/evm'
import { accountContextTransition } from './account-context-transition'
import {
  bindTransfer,
  parseTransferBinding,
  validateTransferBinding,
  type TransferBindingOptions
} from './protocols/transfer-binding'
import { traceDebugStage } from '@/lib/logger'

interface EvmInteractionOptions {
  readonly origin?: string
  readonly displayTokenMetadata?: readonly DisplayedErc20Metadata[]
  readonly signal?: AbortSignal
}

export interface BackgroundEvmTransferControllerOptions
  extends EvmSigningSources, TransferBindingOptions {
  readonly requestTransactionSignature?: (
    pending: AwaitingExternalSignatureEvmTransfer,
    options: EvmInteractionOptions & { validate: () => Promise<void> },
    sign: ReturnType<typeof transactionInteraction>['sign']
  ) => Promise<string>
  readonly orchestrator: EvmTransferOrchestrator
  readonly loadActiveContext: () => Promise<ActiveEvmPortfolioContext | null>
  readonly readTokenAllowance: (token: string, owner: string, spender: string) => Promise<string>
}

function requireOperation(
  context: ActiveEvmPortfolioContext,
  privateAccount: boolean,
  operation: 'transaction' | 'approval' | 'dapp'
) {
  const capabilities = getEvmExecutionCapabilities(context.keyDomainSource, {
    network: DEFAULT_NETWORK,
    mode: privateAccount ? 'private' : 'main',
    bound: privateAccount
  })
  if (!capabilities[operation]) throw new Error('Selected EVM operation is unavailable')
}

export interface BackgroundEvmTransferReview {
  readonly graph: TransactionGraph
  readonly review: {
    readonly chainId: ChainId
    readonly operation: 'transaction'
    readonly summary: SigningSummary
    readonly payloadFingerprint: {
      readonly algorithm: 'sha256'
      readonly digestHex: string
    }
    readonly expiresAt: number
  }
}

export interface BackgroundEvmExternalSigningRequest extends EvmExternalSigningRequest {
  readonly chainId: ChainId
}

function toBackgroundReview(value: PreparedEvmTransferApproval): BackgroundEvmTransferReview {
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

export class BackgroundEvmTransferController {
  private readonly requestTransactionSignature?: BackgroundEvmTransferControllerOptions['requestTransactionSignature']
  private readonly orchestrator: EvmTransferOrchestrator
  private readonly loadActiveContext: () => Promise<ActiveEvmPortfolioContext | null>
  private readonly signing: ReturnType<typeof createEvmTransferSigning>
  private readonly readTokenAllowance: BackgroundEvmTransferControllerOptions['readTokenAllowance']
  private readonly bindings: TransferBindingOptions

  constructor(options: BackgroundEvmTransferControllerOptions) {
    this.requestTransactionSignature = options.requestTransactionSignature
    this.orchestrator = options.orchestrator
    this.loadActiveContext = options.loadActiveContext
    this.signing = createEvmTransferSigning(options)
    this.readTokenAllowance = options.readTokenAllowance
    this.bindings = options
  }

  private signingGuard(context: ActiveEvmPortfolioContext) {
    const guard = this.signing.guard(context)
    if (!guard.resolveExternalSigner) return {}
    return {
      ...guard,
      validateProtocol: (binding: TransactionProtocolBinding) =>
        validateTransferBinding(binding, context.chainAccount.scope, this.bindings)
    }
  }

  private async selectForReview(
    context: ActiveEvmPortfolioContext,
    intent: EvmTransferIntent | EvmContractCallIntent,
    mode: EvmTransferExecutionMode,
    account?: PeaEvmExecutionAccount,
    binding?: TransactionProtocolBinding
  ) {
    const selection = await this.signing.select(context, mode, account)
    if (binding || account || 'calldata' in intent) {
      const approval = 'calldata' in intent && isErc20ApproveCalldata(intent.calldata)
      requireOperation(
        context,
        Boolean(selection.executionAccount),
        approval ? 'approval' : 'transaction'
      )
    }
    if (!binding) return selection
    const { chainAccount } = context
    const sender = selection.executionAccount?.address ?? chainAccount.identity.value
    return {
      ...selection,
      ...(await bindTransfer(
        binding,
        chainAccount.scope,
        sender,
        intent,
        this.bindings,
        mode,
        account
      ))
    }
  }

  async getTokenAllowance(
    token: string,
    spender: string,
    expectedOwner: string,
    executionModeValue: unknown = 'main'
  ): Promise<string> {
    if (executionModeValue !== 'main' && executionModeValue !== 'private') {
      throw new Error('Invalid EVM allowance execution mode')
    }
    if (typeof expectedOwner !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(expectedOwner)) {
      throw new Error('Invalid EVM allowance owner')
    }
    return accountContextTransition.runActiveOperation(async () => {
      const context = await this.requireActiveContext()
      const owner =
        executionModeValue === 'private'
          ? (await this.signing.select(context, 'private')).executionAccount?.address
          : parseEvmAccountBinding(context.chainAccount, context.chainAccount.scope.chainId).address
      if (!owner || owner.toLowerCase() !== expectedOwner.toLowerCase()) {
        throw new Error('EVM allowance owner does not match the selected wallet address')
      }
      return this.readTokenAllowance(token, owner, spender)
    })
  }

  async prepare(
    intentValue: unknown,
    depositBinding?: unknown,
    feeSelectionValue?: unknown,
    executionModeValue: unknown = 'main',
    executionAccount?: PeaEvmExecutionAccount,
    executionBinding?: unknown,
    debugRequestId?: string,
    ignoredPendingTransactionIdValue?: string,
    existingTransactionIdValue?: string,
    existingSegmentIdValue?: string,
    gasStationBufferValue?: unknown
  ): Promise<BackgroundEvmTransferReview> {
    const intent = parseEvmTransferIntent(intentValue)
    const binding = parseTransferBinding(depositBinding, executionBinding)
    const feeSelection =
      feeSelectionValue === undefined ? undefined : parseEvmFeeSelection(feeSelectionValue)
    const ignoredPendingTransactionId =
      ignoredPendingTransactionIdValue === undefined
        ? undefined
        : parseTransactionId(ignoredPendingTransactionIdValue)
    if (executionModeValue !== 'main' && executionModeValue !== 'private') {
      throw new Error('Invalid EVM transfer execution mode')
    }
    if (executionAccount !== undefined && executionModeValue !== 'main') {
      throw new Error('EVM transfer execution account is ambiguous')
    }
    if (gasStationBufferValue !== undefined && typeof gasStationBufferValue !== 'boolean') {
      throw new Error('Invalid EVM Gas Station buffer flag')
    }
    const measure = <T>(stage: string, operation: () => Promise<T>): Promise<T> =>
      debugRequestId ? traceDebugStage(debugRequestId, stage, operation) : operation()
    return accountContextTransition.runActiveOperation(async () => {
      const context = await measure('evm-load-active-context', () => this.requireActiveContext())
      if (!intent.assetId.startsWith(`${context.chainAccount.scope.chainId}/`)) {
        throw new Error('EVM transfer asset does not match the active network')
      }
      const selection = await measure('evm-resolve-confidential-account', () =>
        this.selectForReview(context, intent, executionModeValue, executionAccount, binding)
      )
      return toBackgroundReview(
        await measure('evm-orchestrator-prepare', async () =>
          this.orchestrator.prepare({
            chainAccount: context.chainAccount,
            intent,
            ...selection,
            ...(feeSelection === undefined ? {} : { feeSelection }),
            ...(ignoredPendingTransactionId === undefined ? {} : { ignoredPendingTransactionId }),
            ...(existingTransactionIdValue === undefined
              ? {}
              : { existingTransactionId: parseTransactionId(existingTransactionIdValue) }),
            ...(existingSegmentIdValue === undefined
              ? {}
              : { existingSegmentId: parseTransactionSegmentId(existingSegmentIdValue) }),
            ...(gasStationBufferValue === true ? { gasStationBuffer: true } : {})
          })
        )
      )
    })
  }

  async estimateTransferFee(
    intentValue: unknown,
    feeSelectionValue?: unknown,
    executionModeValue: unknown = 'main',
    executionAccount?: PeaEvmExecutionAccount,
    stationPaysGasValue?: unknown
  ): Promise<EvmFeeEstimate> {
    const intent = parseEvmTransferIntent(intentValue)
    const feeSelection =
      feeSelectionValue === undefined ? undefined : parseEvmFeeSelection(feeSelectionValue)
    if (executionModeValue !== 'main' && executionModeValue !== 'private') {
      throw new Error('Invalid EVM transfer execution mode')
    }
    if (executionAccount !== undefined && executionModeValue !== 'main') {
      throw new Error('EVM transfer execution account is ambiguous')
    }
    if (stationPaysGasValue !== undefined && typeof stationPaysGasValue !== 'boolean') {
      throw new Error('Invalid EVM station gas payment flag')
    }
    return accountContextTransition.runActiveOperation(async () => {
      const context = await this.requireActiveContext()
      if (!intent.assetId.startsWith(`${context.chainAccount.scope.chainId}/`)) {
        throw new Error('EVM transfer asset does not match the active network')
      }
      const selectedExecutionAccount =
        executionModeValue === 'private' || executionAccount
          ? (await this.signing.select(context, executionModeValue, executionAccount))
              .executionAccount
          : undefined
      return this.orchestrator.estimateFee({
        chainAccount: context.chainAccount,
        intent,
        ...(selectedExecutionAccount === undefined
          ? {}
          : { executionAccount: selectedExecutionAccount }),
        ...(feeSelection === undefined ? {} : { feeSelection }),
        ...(stationPaysGasValue === true ? { stationPaysGas: true } : {})
      })
    })
  }

  async estimateContractCallFee(
    intentValue: unknown,
    feeSelectionValue?: unknown,
    executionModeValue: unknown = 'main',
    executionAccount?: PeaEvmExecutionAccount,
    stationPaysGasValue?: unknown
  ): Promise<EvmFeeEstimate> {
    const intent = parseEvmContractCallIntent(intentValue)
    const feeSelection = parseEvmFeeSelection(
      feeSelectionValue ?? { kind: 'tier', tier: 'standard' }
    )
    if (executionModeValue !== 'main' && executionModeValue !== 'private') {
      throw new Error('Invalid EVM contract call execution mode')
    }
    if (executionAccount !== undefined && executionModeValue !== 'main') {
      throw new Error('EVM contract call execution account is ambiguous')
    }
    if (stationPaysGasValue !== undefined && typeof stationPaysGasValue !== 'boolean') {
      throw new Error('Invalid EVM station gas payment flag')
    }
    return accountContextTransition.runActiveOperation(async () => {
      const context = await this.requireActiveContext()
      if (intent.chainId !== context.chainAccount.scope.chainId) {
        throw new Error('EVM contract call does not match the active network')
      }
      const selectedExecutionAccount =
        executionModeValue === 'private' || executionAccount
          ? (await this.signing.select(context, executionModeValue, executionAccount))
              .executionAccount
          : undefined
      return this.orchestrator.estimateFee({
        chainAccount: context.chainAccount,
        intent,
        ...(selectedExecutionAccount === undefined
          ? {}
          : { executionAccount: selectedExecutionAccount }),
        feeSelection,
        ...(stationPaysGasValue === true ? { stationPaysGas: true } : {})
      })
    })
  }

  async prepareContractCall(
    intentValue: unknown,
    feeSelectionValue?: unknown,
    executionBinding?: unknown,
    executionAccount?: PeaEvmExecutionAccount,
    executionModeValue: unknown = 'main',
    debugRequestId?: string,
    reviewedFeeBudget?: EvmReviewedFeeBudget,
    ignoredPendingTransactionIdValue?: string,
    existingTransactionIdValue?: string,
    existingSegmentIdValue?: string,
    gasStationBufferValue?: unknown
  ): Promise<BackgroundEvmTransferReview> {
    const intent = parseEvmContractCallIntent(intentValue)
    const binding = parseTransferBinding(undefined, executionBinding)
    const feeSelection = parseEvmFeeSelection(
      feeSelectionValue ?? { kind: 'tier', tier: 'standard' }
    )
    const ignoredPendingTransactionId =
      ignoredPendingTransactionIdValue === undefined
        ? undefined
        : parseTransactionId(ignoredPendingTransactionIdValue)
    if (executionModeValue !== 'main' && executionModeValue !== 'private') {
      throw new Error('Invalid EVM contract call execution mode')
    }
    if (executionAccount !== undefined && executionModeValue !== 'main') {
      throw new Error('EVM contract call execution account is ambiguous')
    }
    if (gasStationBufferValue !== undefined && typeof gasStationBufferValue !== 'boolean') {
      throw new Error('Invalid EVM Gas Station buffer flag')
    }
    const measure = <T>(stage: string, operation: () => Promise<T>): Promise<T> =>
      debugRequestId ? traceDebugStage(debugRequestId, stage, operation) : operation()
    return accountContextTransition.runActiveOperation(async () => {
      const context = await measure('evm-load-active-context', () => this.requireActiveContext())
      if (intent.chainId !== context.chainAccount.scope.chainId) {
        throw new Error('EVM contract call does not match the active network')
      }
      const selection = await measure('evm-resolve-confidential-account', () =>
        this.selectForReview(context, intent, executionModeValue, executionAccount, binding)
      )
      return toBackgroundReview(
        await measure('evm-orchestrator-prepare', async () =>
          this.orchestrator.prepare({
            chainAccount: context.chainAccount,
            intent,
            feeSelection,
            reviewedFeeBudget,
            ...selection,
            ...(ignoredPendingTransactionId === undefined ? {} : { ignoredPendingTransactionId }),
            ...(existingTransactionIdValue === undefined
              ? {}
              : { existingTransactionId: parseTransactionId(existingTransactionIdValue) }),
            ...(existingSegmentIdValue === undefined
              ? {}
              : { existingSegmentId: parseTransactionSegmentId(existingSegmentIdValue) }),
            ...(gasStationBufferValue === true ? { gasStationBuffer: true } : {})
          })
        )
      )
    })
  }

  async prepareCancel(
    originalTransactionIdValue: string,
    executionModeValue: unknown = 'main',
    feeSelectionValue?: unknown
  ): Promise<BackgroundEvmTransferReview> {
    return this.prepareReplacement(
      'cancel',
      originalTransactionIdValue,
      executionModeValue,
      feeSelectionValue
    )
  }

  async prepareSpeedUp(
    originalTransactionIdValue: string,
    executionModeValue: unknown = 'main',
    feeSelectionValue?: unknown
  ): Promise<BackgroundEvmTransferReview> {
    return this.prepareReplacement(
      'speed-up',
      originalTransactionIdValue,
      executionModeValue,
      feeSelectionValue
    )
  }

  async estimateReplacementFee(
    action: 'cancel' | 'speed-up',
    originalTransactionIdValue: string,
    executionModeValue: unknown = 'main',
    feeSelectionValue?: unknown
  ): Promise<EvmFeeEstimate> {
    const originalTransactionId = parseTransactionId(originalTransactionIdValue)
    const feeSelection = parseEvmFeeSelection(feeSelectionValue ?? { kind: 'tier', tier: 'fast' })
    if (executionModeValue !== 'main' && executionModeValue !== 'private') {
      throw new Error('Invalid EVM replacement execution mode')
    }
    return accountContextTransition.runActiveOperation(async () => {
      const context = await this.requireActiveContext()
      return this.orchestrator.estimateReplacementFee({
        action,
        chainAccount: context.chainAccount,
        originalTransactionId,
        ...(executionModeValue === 'private' &&
          (await this.signing.select(context, executionModeValue))),
        feeSelection
      })
    })
  }

  async estimateNonceRecoveryFee(
    executionModeValue: unknown = 'main',
    feeSelectionValue?: unknown
  ): Promise<EvmFeeEstimate> {
    const feeSelection = parseEvmFeeSelection(feeSelectionValue ?? { kind: 'tier', tier: 'fast' })
    if (executionModeValue !== 'main' && executionModeValue !== 'private') {
      throw new Error('Invalid EVM nonce recovery execution mode')
    }
    return accountContextTransition.runActiveOperation(async () => {
      const context = await this.requireActiveContext()
      const executionAccount =
        executionModeValue === 'private'
          ? (await this.signing.select(context, executionModeValue)).executionAccount
          : undefined
      return this.orchestrator.estimateNonceRecoveryFee({
        chainAccount: context.chainAccount,
        ...(executionAccount === undefined ? {} : { executionAccount }),
        feeSelection
      })
    })
  }

  private async prepareReplacement(
    action: 'cancel' | 'speed-up',
    originalTransactionIdValue: string,
    executionModeValue: unknown = 'main',
    feeSelectionValue?: unknown
  ): Promise<BackgroundEvmTransferReview> {
    const originalTransactionId = parseTransactionId(originalTransactionIdValue)
    const feeSelection =
      feeSelectionValue === undefined ? undefined : parseEvmFeeSelection(feeSelectionValue)
    if (executionModeValue !== 'main' && executionModeValue !== 'private') {
      throw new Error('Invalid EVM replacement execution mode')
    }
    return accountContextTransition.runActiveOperation(async () => {
      const context = await this.requireActiveContext()
      return toBackgroundReview(
        await this.orchestrator[action === 'cancel' ? 'prepareCancel' : 'prepareSpeedUp']({
          chainAccount: context.chainAccount,
          originalTransactionId,
          ...(feeSelection === undefined ? {} : { feeSelection }),
          ...(await this.signing.select(context, executionModeValue))
        })
      )
    })
  }

  async getNonceRecovery(
    executionModeValue: unknown = 'main'
  ): Promise<EvmNonceRecoveryState | null> {
    if (executionModeValue !== 'main' && executionModeValue !== 'private') {
      throw new Error('Invalid EVM nonce recovery execution mode')
    }
    return accountContextTransition.runActiveOperation(async () => {
      const context = await this.requireActiveContext()
      const executionAccount =
        executionModeValue === 'private'
          ? (await this.signing.select(context, executionModeValue)).executionAccount
          : undefined
      return this.orchestrator.getNonceRecovery({
        chainAccount: context.chainAccount,
        ...(executionAccount === undefined ? {} : { executionAccount })
      })
    })
  }

  async prepareNonceRecovery(
    executionModeValue: unknown = 'main',
    feeSelectionValue?: unknown
  ): Promise<BackgroundEvmTransferReview> {
    if (executionModeValue !== 'main' && executionModeValue !== 'private') {
      throw new Error('Invalid EVM nonce recovery execution mode')
    }
    const feeSelection: EvmFeeSelection | undefined =
      feeSelectionValue === undefined ? undefined : parseEvmFeeSelection(feeSelectionValue)
    return accountContextTransition.runActiveOperation(async () => {
      const context = await this.requireActiveContext()
      return toBackgroundReview(
        await this.orchestrator.prepareNonceRecovery({
          chainAccount: context.chainAccount,
          ...(feeSelection === undefined ? {} : { feeSelection }),
          ...(await this.signing.select(context, executionModeValue))
        })
      )
    })
  }

  async approve(
    transactionIdValue: string,
    payloadFingerprint: string,
    authorizeInternalSigning?: () => Promise<void>
  ): Promise<EvmTransferApprovalResult> {
    return this.approveWithGuard(
      transactionIdValue,
      payloadFingerprint,
      authorizeInternalSigning &&
        (async context => {
          if (this.signing.guard(context).resolveExternalSigner)
            throw new Error('Hardware signature is required')
          await authorizeInternalSigning()
        })
    )
  }

  async approveForDApp(
    transactionIdValue: string,
    payloadFingerprint: string,
    authorize: (context: ActiveEvmPortfolioContext) => Promise<void>,
    options: EvmInteractionOptions = {}
  ): Promise<EvmTransferSubmission> {
    const transactionId = parseTransactionId(transactionIdValue)
    const revalidate = async (context: ActiveEvmPortfolioContext) => {
      options.signal?.throwIfAborted()
      await authorize(context)
      options.signal?.throwIfAborted()
    }
    const result = await this.approveWithGuard(
      transactionId,
      payloadFingerprint,
      revalidate,
      options
    )
    if (result.status !== 'external-signature-required') return result

    const guardedInput = async () => {
      const context = await this.requireActiveHardwareContext()
      const scope = context.chainAccount.scope
      if (
        scope.keyDomainId !== result.graph.root.scope.keyDomainId ||
        scope.accountId !== result.graph.root.scope.accountId ||
        scope.chainId !== result.graph.root.intent?.sender?.chainId
      ) {
        throw new Error('EVM account changed after approval')
      }
      return {
        ...this.signingGuard(context),
        scope,
        transactionId,
        authorize: () => revalidate(context),
        signal: options.signal
      }
    }
    const current = () =>
      accountContextTransition.runActiveOperation(async () => {
        const review = await this.orchestrator.readExternalSigning(await guardedInput())
        if (
          !review ||
          review.pending.payloadFingerprint !== payloadFingerprint ||
          review.pending.expiresAt !== result.expiresAt
        ) {
          throw new Error('EVM transaction changed after approval')
        }
        return review
      })
    try {
      if (!this.requestTransactionSignature) throw new Error('EVM signing is unavailable')
      const { pending, interaction } = await current()
      const signature = await this.requestTransactionSignature(
        pending,
        {
          ...options,
          validate: async () => {
            const { pending: latest } = await current()
            if (
              latest.externalSigner.bindingId !== pending.externalSigner.bindingId ||
              latest.signingCommandId !== pending.signingCommandId ||
              latest.signingExecution.request.value !== pending.signingExecution.request.value
            ) {
              throw new Error('EVM transaction changed before signing')
            }
          }
        },
        interaction.sign
      )
      return await accountContextTransition.runActiveOperation(async () =>
        this.orchestrator.submitExternalSignature({
          ...(await guardedInput()),
          payloadFingerprint,
          signatureCborBase64: signature
        })
      )
    } catch (error) {
      await this.rejectForScope(transactionId, result.graph.root.scope).catch(() => {})
      throw error
    }
  }

  private async approveWithGuard(
    transactionIdValue: string,
    payloadFingerprint: string,
    authorize?: (context: ActiveEvmPortfolioContext) => Promise<void>,
    interaction?: EvmInteractionOptions
  ): Promise<EvmTransferApprovalResult> {
    const transactionId = parseTransactionId(transactionIdValue)
    return accountContextTransition.runActiveOperation(async () => {
      const context = await this.requireActiveContext()
      await authorize?.(context)
      const pending = await this.orchestrator.getPendingApproval({
        scope: context.chainAccount.scope,
        transactionId
      })
      const protocol = pending?.graph.root.intent?.protocol
      const sender = pending?.graph.root.intent?.sender
      if (
        sender &&
        (interaction ||
          protocol ||
          pending.graph.root.kind === 'approve' ||
          pending.graph.root.kind === 'contract-call')
      ) {
        const main = parseEvmAccountBinding(context.chainAccount, sender.chainId)
        requireOperation(
          context,
          sender.address.toLowerCase() !== main.address.toLowerCase(),
          interaction ? 'dapp' : pending.graph.root.kind === 'approve' ? 'approval' : 'transaction'
        )
      }
      if (protocol) {
        await validateTransferBinding(
          protocol,
          context.chainAccount.scope,
          this.bindings,
          pending.graph,
          interaction ? undefined : context.chainAccount.identity.value
        )
      }
      return this.orchestrator.approve({
        ...this.signingGuard(context),
        ...(interaction &&
          authorize && { authorize: () => authorize(context), signal: interaction.signal }),
        scope: context.chainAccount.scope,
        transactionId,
        payloadFingerprint
      })
    })
  }

  async getExternalSigningRequest(
    transactionIdValue: string
  ): Promise<BackgroundEvmExternalSigningRequest | null> {
    const transactionId = parseTransactionId(transactionIdValue)
    return accountContextTransition.runActiveOperation(async () => {
      const context = await this.requireActiveHardwareContext()
      const request = await this.orchestrator.getExternalSigningRequest({
        ...this.signingGuard(context),
        scope: context.chainAccount.scope,
        transactionId
      })
      return request
        ? Object.freeze({ ...request, chainId: context.chainAccount.scope.chainId })
        : null
    })
  }

  async submitExternalSignature(
    transactionIdValue: string,
    payloadFingerprint: string,
    signatureCborBase64: string
  ): Promise<EvmTransferSubmission> {
    const transactionId = parseTransactionId(transactionIdValue)
    return accountContextTransition.runActiveOperation(async () => {
      const context = await this.requireActiveHardwareContext()
      return this.orchestrator.submitExternalSignature({
        ...this.signingGuard(context),
        scope: context.chainAccount.scope,
        transactionId,
        payloadFingerprint,
        signatureCborBase64
      })
    })
  }

  async getPendingApproval(
    transactionIdValue: string
  ): Promise<BackgroundEvmTransferReview | null> {
    const transactionId = parseTransactionId(transactionIdValue)
    return accountContextTransition.runActiveOperation(async () => {
      const context = await this.requireActiveContext()
      const pending = await this.orchestrator.getPendingApproval({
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
      return this.orchestrator.reject({
        scope: context.chainAccount.scope,
        transactionId
      })
    })
  }

  rejectForScope(
    transactionIdValue: string,
    scope: TransactionAccountScope
  ): Promise<TransactionGraph> {
    return this.orchestrator.reject({
      scope,
      transactionId: parseTransactionId(transactionIdValue)
    })
  }

  async resumeBroadcast(transactionIdValue: string): Promise<EvmTransferSubmission> {
    const transactionId = parseTransactionId(transactionIdValue)
    return accountContextTransition.runActiveOperation(async () => {
      const context = await this.requireActiveContext()
      return this.orchestrator.resumeBroadcast({
        ...this.signingGuard(context),
        scope: context.chainAccount.scope,
        transactionId
      })
    })
  }

  cancelAwaitingApprovalsForScope(scope: TransactionAccountScope): Promise<number> {
    return this.orchestrator.cancelAwaitingApprovalsForScope(scope)
  }

  cancelAwaitingApprovalsExceptScope(scope: TransactionAccountScope): Promise<number> {
    return this.orchestrator.cancelAwaitingApprovalsExceptScope(scope)
  }

  clearPendingTransfers(): Promise<number> {
    return this.orchestrator.clearPendingTransfers()
  }

  async clearActivity(
    expected: TransactionAccountScope,
    assertAvailable: () => Promise<void>
  ): Promise<number> {
    return accountContextTransition.runActiveOperation(async () => {
      const { chainAccount } = await this.requireActiveContext()
      const { keyDomainId, accountId, chainId } = chainAccount.scope
      if (keyDomainId !== expected.keyDomainId || accountId !== expected.accountId) {
        throw new Error('The active account changed')
      }
      await assertAvailable()
      return this.orchestrator.clearActivity({ keyDomainId, accountId }, chainId)
    })
  }

  cancelAllAwaitingApprovals(): Promise<number> {
    return this.orchestrator.cancelAllAwaitingApprovals()
  }

  private async requireActiveContext(): Promise<ActiveEvmPortfolioContext> {
    const context = await this.loadActiveContext()
    if (!context) throw new Error('The active Account has no EVM ChainAccount')
    return context
  }

  private async requireActiveHardwareContext(): Promise<ActiveEvmPortfolioContext> {
    const context = await this.requireActiveContext()
    if (!this.signing.guard(context).resolveExternalSigner) {
      throw new Error('The active Wallet is not an EVM-capable hardware Wallet')
    }
    return context
  }
}
