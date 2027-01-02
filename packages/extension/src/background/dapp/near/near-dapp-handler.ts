import { keySourceSupportsChainFamily } from '@/core/accounts/application/key-source-chain-policy'
import {
  supportsNativeMessage,
  supportsNearDelegateAction
} from '@/core/wallet/execution-capability'
import { nearAccountStorageReserveYocto } from '@/core/chains/near'
import {
  NativeTransferProviderError,
  parseNativeTransferNoParams,
  type NativeTransferDAppRuntimeMethod,
  type NearDAppRuntimeMethod
} from '@/core/dapp/native-transfer-provider'
import {
  nearMlDsaExtraExecutionGas,
  nearSignedBatchNativeCost,
  type NearBatchNativeCost
} from '@/infrastructure/chains/near/near-network-fee'
import { formatNearBalanceShortage } from '@/core/chains/near/balance-shortage'
import { nearTransactionNetworkAdapter } from '@/infrastructure/chains/near/near-transaction-network-adapter'
import {
  NearRpcError,
  type NearCommitBroadcastRpc,
  type NearReadRpc
} from '@/infrastructure/chains/near/near-rpc-types'
import type { NearMultichainSigningClient } from '@/infrastructure/keyring/multichain/near-signing-client'
import type { PreparedSigningCommand } from '@/core/keyring/ports'
import { EXTENDED_APPROVAL_TIMEOUT_MS } from '../../surface/pending-requests'
import {
  assertNativeAuthorization,
  confirmNativeDAppSigningBatch,
  type NativeDAppSigningOptions,
  type AuthorizedNativeAccount,
  type NativeTransferDAppTabInfo
} from '../native-transfer-dapp-handler'
import { getTrustedChainAdapter, type TrustedSigningScope } from '../../chains/index'
import type { ActiveNearTransferContext } from '../../chains/near/near-transfer-controller'
import {
  nearDAppTransactionSigningKind,
  type NearDAppExecutionIdentity
} from '@/core/accounts/execution-identity'
import type {
  DAppSessionAccountProposal,
  DAppSessionAccountSelection
} from '../dapp-session-accounts'
import {
  encodeNearSigningActions,
  parseNearDAppDelegateActions,
  parseNearDAppMessage,
  parseNearDAppTransaction,
  parseNearDAppTransactionBatch,
  type NearDelegateActionsRequest,
  type NearMessageRequest,
  type NearTransactionRequest
} from '@/core/chains/near/near-dapp-codecs'

const MAXIMUM_U64 = 18_446_744_073_709_551_615n

export interface NearDAppRequest {
  readonly method: NearDAppRuntimeMethod
  readonly params?: readonly unknown[]
}

export interface BackgroundNearDAppHandlerOptions extends NativeDAppSigningOptions<
  ActiveNearTransferContext,
  'nearTransaction' | 'nearMessage' | 'nearDelegateAction'
> {
  readonly signer: Pick<NearMultichainSigningClient, 'prepare' | 'confirm' | 'cancel'>
  readonly rpc: Pick<
    NearReadRpc,
    | 'assertExpectedChain'
    | 'getAccessKey'
    | 'getFinalBlock'
    | 'getAccount'
    | 'getGasPrice'
    | 'getNativeTransferCostConfig'
  > &
    NearCommitBroadcastRpc
  /** Gas Station entry; injected so this handler stays importable from Node tests. */
  readonly gasStation?: { readonly available: (walletSource: unknown) => Promise<boolean> }
  /** Reads a dApp funding task so a settled top-up marks the batch as Station-paid. */
  readonly readDAppFundingTask?: (
    intentKey: string
  ) => Promise<Readonly<{ readonly status: string }> | null>
  readonly resolveExecutionIdentity?: (
    account: AuthorizedNativeAccount<ActiveNearTransferContext>
  ) => Promise<NearDAppExecutionIdentity>
}

export class BackgroundNearDAppHandler {
  constructor(private readonly options: BackgroundNearDAppHandlerOptions) {}

  async request(
    request: NearDAppRequest,
    origin: string,
    tabInfo: NativeTransferDAppTabInfo
  ): Promise<unknown> {
    if (request.method === 'getNetwork') {
      parseNativeTransferNoParams(request.params)
      const chainId = this.options.network.chainId
      if (chainId !== 'near:mainnet' && chainId !== 'near:testnet') {
        throw new NativeTransferProviderError(4200, 'The active NEAR network is unavailable.')
      }
      return chainId
    }
    if (request.method === 'signTransaction') {
      const {
        signed: [signedTx]
      } = await this.signTransactions([parseNearDAppTransaction(request.params)], origin, tabInfo)
      return signedTx
    }
    if (request.method === 'requestSignTransactions') {
      const { signed } = await this.signTransactions(
        parseNearDAppTransactionBatch(request.params),
        origin,
        tabInfo
      )
      return Object.freeze({
        txs: Object.freeze(signed.map(signedTx => Object.freeze({ signedTx })))
      })
    }
    if (request.method === 'signAndSendTransaction') {
      const [result] = await this.signAndSendTransactions(
        [parseNearDAppTransaction(request.params)],
        origin,
        tabInfo
      )
      return result
    }
    if (request.method === 'signAndSendTransactions') {
      return this.signAndSendTransactions(
        parseNearDAppTransactionBatch(request.params),
        origin,
        tabInfo
      )
    }
    if (request.method === 'signMessage') {
      return this.signMessage(parseNearDAppMessage(request.params), origin, tabInfo)
    }
    if (request.method === 'getDelegateActionSupport') {
      parseNativeTransferNoParams(request.params)
      return this.getDelegateActionSupport(origin)
    }
    if (request.method === 'signDelegateActions') {
      return this.signDelegateActions(parseNearDAppDelegateActions(request.params), origin, tabInfo)
    }
    return this.options.native.request(
      { ...request, method: request.method as NativeTransferDAppRuntimeMethod },
      origin,
      tabInfo
    )
  }

  notifyAccountsChanged(origin?: string): Promise<void> {
    return this.options.native.notifyAccountsChanged(origin)
  }

  connectCurrentAccountToDApp(origin: string): Promise<void> {
    return this.options.native.connectCurrentAccountToDApp(origin)
  }

  prepareSessionAccountSelection(origin: string): Promise<DAppSessionAccountProposal> {
    return this.options.native.prepareSessionAccountSelection(origin)
  }

  resolveSessionAccountSelection(
    proposal: DAppSessionAccountProposal,
    selectedIds: readonly string[]
  ): Promise<DAppSessionAccountSelection> {
    return this.options.native.resolveSessionAccountSelection(proposal, selectedIds)
  }

  getSessionAccounts(origin: string): Promise<readonly string[]> {
    return this.options.native.getSessionAccounts(origin)
  }

  private async loadExecutionAccount(origin: string): Promise<
    AuthorizedNativeAccount<ActiveNearTransferContext> & {
      readonly executionIdentity: NearDAppExecutionIdentity
    }
  > {
    const active = await this.options.loadAuthorizedAccount(origin)
    const executionIdentity = this.options.resolveExecutionIdentity
      ? await this.options.resolveExecutionIdentity(active)
      : Object.freeze({
          mode: 'main' as const,
          address: active.address,
          publicKey: active.context.publicKey,
          signingKind: nearDAppTransactionSigningKind('main'),
          revision: 0
        })
    if (executionIdentity.mode === 'main' && executionIdentity.address !== active.address) {
      throw new Error('Main execution identity does not match the active NEAR account')
    }
    return Object.freeze({
      ...active,
      address: executionIdentity.address,
      publicKey: executionIdentity.publicKey,
      executionIdentity
    })
  }

  private async signTransactions(
    requests: readonly NearTransactionRequest[],
    origin: string,
    tabInfo: NativeTransferDAppTabInfo
  ): Promise<
    Readonly<{
      signed: readonly string[]
      account: AuthorizedNativeAccount<ActiveNearTransferContext>
    }>
  > {
    return this.options.runActiveOperation(async () => {
      const active = await this.loadExecutionAccount(origin)
      if (!keySourceSupportsChainFamily(active.context.keyDomainSource, 'near')) {
        throw new NativeTransferProviderError(
          4200,
          'NEAR transaction signing is not available for this account.'
        )
      }
      const publicKey = active.executionIdentity.publicKey
      await this.options.rpc.assertExpectedChain()
      const accessKey = await this.options.rpc.getAccessKey(active.address, publicKey)
      if (!accessKey) {
        throw new NativeTransferProviderError(4100, 'The active NEAR access key is not registered.')
      }
      if (accessKey.permission.kind !== 'full-access') {
        throw new NativeTransferProviderError(
          4200,
          'NEAR dApp transactions require a full-access key.'
        )
      }
      const baseNonce = BigInt(accessKey.nonce)
      if (baseNonce + BigInt(requests.length) > MAXIMUM_U64) {
        throw new NativeTransferProviderError(
          4200,
          'The active NEAR access-key nonce is exhausted.'
        )
      }
      const signed: string[] = []
      const signing = getTrustedChainAdapter({
        family: 'near',
        capability: 'signing',
        scope: this.signingContext(active, origin, tabInfo)
      }).signing
      for (const [index, request] of requests.entries()) {
        if (request.signerId !== undefined && request.signerId !== active.address) {
          throw new NativeTransferProviderError(4100, 'The requested NEAR signer is not active.')
        }
        const signature = await signing.signTransaction({
          request,
          nonce: (baseNonce + BigInt(index) + 1n).toString(),
          blockHash: accessKey.blockHash
        })
        signed.push(signature)
      }
      return Object.freeze({ signed: Object.freeze(signed), account: active })
    })
  }

  /** The batch numbers the approval page shows and the balance checks enforce. */
  private readBatchNativeCost(
    active: AuthorizedNativeAccount<ActiveNearTransferContext> & {
      readonly executionIdentity: NearDAppExecutionIdentity
    },
    requests: readonly NearTransactionRequest[],
    account: Readonly<{ readonly amountRaw: string; readonly storageUsage: number }>,
    gasPriceRaw: string,
    costs: Awaited<ReturnType<NearReadRpc['getNativeTransferCostConfig']>>
  ): NearBatchNativeCost & {
    readonly requiredNativeRaw: string
    readonly nativeBalanceRaw: string
  } {
    const cost = nearSignedBatchNativeCost({
      signerId: active.address,
      transactions: requests,
      gasPriceYocto: BigInt(gasPriceRaw),
      costs,
      extraExecutionGas: nearMlDsaExtraExecutionGas(active.executionIdentity.publicKey),
      storageReserveYocto: nearAccountStorageReserveYocto(
        BigInt(account.storageUsage),
        BigInt(costs.storageAmountPerByteRaw)
      )
    })
    return Object.freeze({
      ...cost,
      requiredNativeRaw: (
        BigInt(cost.depositsRaw) +
        BigInt(cost.storageReserveRaw) +
        BigInt(cost.maximumFeeRaw)
      ).toString(),
      nativeBalanceRaw: account.amountRaw
    })
  }

  private async readBatchFee(
    active: AuthorizedNativeAccount<ActiveNearTransferContext> & {
      readonly executionIdentity: NearDAppExecutionIdentity
    },
    requests: readonly NearTransactionRequest[]
  ) {
    const [account, gasPriceRaw, costs] = await Promise.all([
      this.options.rpc.getAccount(active.address),
      this.options.rpc.getGasPrice(),
      this.options.rpc.getNativeTransferCostConfig()
    ])
    if (!account) {
      throw new NativeTransferProviderError(4100, 'The active NEAR account is unavailable.')
    }
    return this.readBatchNativeCost(active, requests, account, gasPriceRaw, costs)
  }

  /** Reads account, nonce and fee under the lock, then hands off to lock-free approvals. */
  private async surveyBroadcastBatch(
    requests: readonly NearTransactionRequest[],
    origin: string
  ): Promise<
    Readonly<{
      active: AuthorizedNativeAccount<ActiveNearTransferContext> & {
        readonly executionIdentity: NearDAppExecutionIdentity
      }
      blockHash: string
      baseNonce: bigint
      fee: NearBatchNativeCost & {
        readonly requiredNativeRaw: string
        readonly nativeBalanceRaw: string
      }
      stationPaysGas: boolean
    }>
  > {
    const active = await this.loadExecutionAccount(origin)
    if (!keySourceSupportsChainFamily(active.context.keyDomainSource, 'near')) {
      throw new NativeTransferProviderError(
        4200,
        'NEAR transaction signing is not available for this account.'
      )
    }
    await this.options.rpc.assertExpectedChain()
    const accessKey = await this.options.rpc.getAccessKey(
      active.address,
      active.executionIdentity.publicKey
    )
    if (!accessKey) {
      throw new NativeTransferProviderError(4100, 'The active NEAR access key is not registered.')
    }
    if (accessKey.permission.kind !== 'full-access') {
      throw new NativeTransferProviderError(
        4200,
        'NEAR dApp transactions require a full-access key.'
      )
    }
    const baseNonce = BigInt(accessKey.nonce)
    if (baseNonce + BigInt(requests.length) > MAXIMUM_U64) {
      throw new NativeTransferProviderError(4200, 'The active NEAR access-key nonce is exhausted.')
    }
    const fee = await this.readBatchFee(active, requests)
    const stationOffered = await (
      this.options.gasStation?.available(active.context.keyDomainSource) ?? Promise.resolve(false)
    ).catch(() => false)
    let stationPaysGas = false
    if (BigInt(fee.nativeBalanceRaw) < BigInt(fee.requiredNativeRaw)) {
      // The Station pays gas only; a deposit shortfall keeps the existing error.
      if (BigInt(fee.nativeBalanceRaw) < BigInt(fee.depositsRaw) || !stationOffered) {
        throw new NativeTransferProviderError(
          -32603,
          formatNearBalanceShortage(fee.nativeBalanceRaw, fee.requiredNativeRaw)
        )
      }
      stationPaysGas = true
    }
    return Object.freeze({
      active,
      blockHash: accessKey.blockHash,
      baseNonce,
      fee,
      stationPaysGas
    })
  }

  private async signAndSendTransactions(
    requests: readonly NearTransactionRequest[],
    origin: string,
    tabInfo: NativeTransferDAppTabInfo
  ): Promise<readonly Readonly<Record<string, unknown>>[]> {
    // Approvals may wait minutes for Gas Station funding, so only the survey holds the lock.
    const batchStartedAt = Date.now()
    const survey = await this.options.runActiveOperation(() =>
      this.surveyBroadcastBatch(requests, origin)
    )
    const { active } = survey
    let baseNonce = survey.baseNonce
    let blockHash = survey.blockHash
    let fee = survey.fee
    let stationBatch = false
    let batchDeadlineAt: number | null = null
    // The refresh being prepared; applied only when its command becomes the review.
    let stagedRefresh: {
      readonly baseNonce: bigint
      readonly blockHash: string
      readonly fee: NearBatchNativeCost & {
        readonly requiredNativeRaw: string
        readonly nativeBalanceRaw: string
      }
    } | null = null
    const signed: string[] = []
    const signing = getTrustedChainAdapter({
      family: 'near',
      capability: 'signing',
      scope: this.signingContext(active, origin, tabInfo)
    }).signing

    const readRefreshedBatchFee = async (): Promise<
      NearBatchNativeCost & {
        readonly requiredNativeRaw: string
        readonly nativeBalanceRaw: string
      }
    > => {
      const refreshed = await this.readBatchFee(active, requests)
      // Deposits are principal; the Gas Station never funds them.
      if (BigInt(refreshed.nativeBalanceRaw) < BigInt(refreshed.depositsRaw)) {
        throw new NativeTransferProviderError(
          -32603,
          formatNearBalanceShortage(refreshed.nativeBalanceRaw, refreshed.depositsRaw)
        )
      }
      return refreshed
    }

    const assertBatchReady = async (): Promise<void> => {
      const accessKey = await this.options.rpc.getAccessKey(
        active.address,
        active.executionIdentity.publicKey
      )
      if (!accessKey || accessKey.permission.kind !== 'full-access') {
        throw new NativeTransferProviderError(4100, 'The active NEAR access key is not registered.')
      }
      if (BigInt(accessKey.nonce) !== baseNonce) {
        throw new NativeTransferProviderError(
          4100,
          'The NEAR access-key nonce changed. Request the batch again.'
        )
      }
      const account = await this.options.rpc.getAccount(active.address)
      if (!account) {
        throw new NativeTransferProviderError(4100, 'The active NEAR account is unavailable.')
      }
      if (BigInt(account.amountRaw) < BigInt(fee.requiredNativeRaw)) {
        throw new NativeTransferProviderError(
          -32603,
          formatNearBalanceShortage(account.amountRaw, fee.requiredNativeRaw)
        )
      }
    }

    const refreshState =
      (index: number) =>
      (): Promise<{
        readonly nonce: string
        readonly blockHash: string
      }> =>
        this.options.runActiveOperation(async () => {
          const current = await this.loadExecutionAccount(origin)
          assertNativeAuthorization(survey.active, current)
          const accessKey = await this.options.rpc.getAccessKey(
            active.address,
            active.executionIdentity.publicKey
          )
          if (!accessKey || accessKey.permission.kind !== 'full-access') {
            throw new NativeTransferProviderError(
              4100,
              'The active NEAR access key is not registered.'
            )
          }
          // Stage the whole refresh: nothing commits until the replacement command is
          // prepared and displayed, so a failed prepare or fee read leaves the reviewed
          // batch state untouched, exactly as the still-displayed review shows it.
          const nextBaseNonce = BigInt(accessKey.nonce)
          if (signed.length > 0) {
            // Any signature fixes the batch's nonces; a moved chain nonce rejects it.
            if (nextBaseNonce !== baseNonce) {
              throw new NativeTransferProviderError(
                4100,
                'The NEAR access-key nonce changed. Request the batch again.'
              )
            }
          } else if (nextBaseNonce + BigInt(requests.length) > MAXIMUM_U64) {
            throw new NativeTransferProviderError(
              4200,
              'The active NEAR access-key nonce is exhausted.'
            )
          }
          const refreshedFee = await readRefreshedBatchFee()
          stagedRefresh = {
            baseNonce: nextBaseNonce,
            blockHash: accessKey.blockHash,
            fee: refreshedFee
          }
          return {
            nonce: (nextBaseNonce + BigInt(index) + 1n).toString(),
            blockHash: accessKey.blockHash
          }
        })

    const commitRefresh = () => {
      if (!stagedRefresh) return
      baseNonce = stagedRefresh.baseNonce
      blockHash = stagedRefresh.blockHash
      fee = stagedRefresh.fee
      stagedRefresh = null
    }

    const markStationBatch = async (decision: {
      readonly approved: boolean
      readonly requestId: string
    }): Promise<void> => {
      if (!decision.approved) return
      // A settled dApp funding task marks the batch; this also covers a user-chosen
      // Station payment when the balance was already sufficient.
      const task = this.options.readDAppFundingTask
        ? await this.options.readDAppFundingTask(`dapp:${decision.requestId}`).catch(() => null)
        : null
      if (task?.status === 'completed') {
        stationBatch = true
        batchDeadlineAt = batchStartedAt + EXTENDED_APPROVAL_TIMEOUT_MS
      }
    }

    const assertBatchUnexpired = (): void => {
      if (batchDeadlineAt !== null && Date.now() >= batchDeadlineAt) {
        throw new NativeTransferProviderError(
          4001,
          'The NEAR transaction batch timed out. Request it again.'
        )
      }
    }

    for (const [index, request] of requests.entries()) {
      if (request.signerId !== undefined && request.signerId !== active.address) {
        throw new NativeTransferProviderError(4100, 'The requested NEAR signer is not active.')
      }
      const first = index === 0
      if (!first) assertBatchUnexpired()
      // The fee breakdown rides on every sign-and-send review; the payer choice
      // availability is decided by the fee control's own Station catalog.
      const approvalData = (): Record<string, unknown> => ({
        nearFee: {
          depositsRaw: fee.depositsRaw,
          storageReserveRaw: fee.storageReserveRaw,
          maximumFeeRaw: fee.maximumFeeRaw,
          gasUnits: fee.gasUnits,
          requiredNativeRaw: fee.requiredNativeRaw,
          nativeBalanceRaw: fee.nativeBalanceRaw,
          transactionCount: requests.length
        },
        // Only the first review chooses; the rest display the shared fee.
        ...(first ? {} : { selectable: false }),
        ...((first && survey.stationPaysGas) || (!first && stationBatch)
          ? { stationPaysGas: true }
          : {}),
        ...(batchDeadlineAt === null ? {} : { batchDeadlineAt })
      })
      const signature = await signing.signTransaction({
        request,
        nonce: (baseNonce + BigInt(index) + 1n).toString(),
        blockHash,
        approval: {
          inActiveOperation: false,
          approvalData,
          assertReady: assertBatchReady,
          ...(first ? { onDecided: markStationBatch } : {}),
          refreshState: refreshState(index),
          commitRefresh
        }
      })
      signed.push(signature)
    }

    const results: Readonly<Record<string, unknown>>[] = []
    for (const [index, transaction] of signed.entries()) {
      const result = await this.options.runActiveOperation(async () => {
        const current = await this.loadExecutionAccount(origin)
        assertNativeAuthorization(active, current)
        await tabInfo.sourceDocument?.check()
        if (index === 0) {
          assertBatchUnexpired()
          // Nothing may have consumed the batch's nonces between signing and broadcast.
          const accessKey = await this.options.rpc.getAccessKey(
            active.address,
            active.executionIdentity.publicKey
          )
          if (
            !accessKey ||
            accessKey.permission.kind !== 'full-access' ||
            BigInt(accessKey.nonce) !== baseNonce
          ) {
            throw new NativeTransferProviderError(
              4100,
              'The NEAR access-key nonce changed. Request the batch again.'
            )
          }
        }
        try {
          return await nearTransactionNetworkAdapter.broadcastAndWait(this.options.rpc, transaction)
        } catch (error) {
          if (error instanceof NearRpcError) {
            throw new NativeTransferProviderError(-32603, error.message)
          }
          throw error
        }
      })
      results.push(result)
    }
    return Object.freeze(results)
  }

  private async getDelegateActionSupport(origin: string): Promise<boolean> {
    try {
      const active = await this.loadExecutionAccount(origin)
      if (active.executionIdentity.mode !== 'main') return false
      await this.options.rpc.assertExpectedChain()
      const accessKey = await this.options.rpc.getAccessKey(
        active.address,
        active.executionIdentity.publicKey
      )
      return supportsNearDelegateAction({
        mode: active.executionIdentity.mode,
        source: active.context.keyDomainSource,
        publicKey: active.executionIdentity.publicKey,
        permissionKind: accessKey?.permission.kind
      })
    } catch {
      return false
    }
  }

  private async signDelegateActions(
    request: NearDelegateActionsRequest,
    origin: string,
    tabInfo: NativeTransferDAppTabInfo
  ): Promise<Readonly<{ signedDelegateActions: readonly string[] }>> {
    return this.options.runActiveOperation(async () => {
      const active = await this.loadExecutionAccount(origin)
      if (request.signerId !== undefined && request.signerId !== active.address) {
        throw new NativeTransferProviderError(4100, 'The requested NEAR signer is not active.')
      }
      if (
        request.network !== undefined &&
        request.network !==
          (active.context.chainAccount.scope.chainId === 'near:mainnet' ? 'mainnet' : 'testnet')
      ) {
        throw new NativeTransferProviderError(4200, 'The requested NEAR network is not active.')
      }
      const supported = await this.getDelegateActionSupport(origin)
      if (!supported) {
        throw new NativeTransferProviderError(
          4200,
          'NEAR delegate actions are not available for this account.'
        )
      }
      const publicKey = active.executionIdentity.publicKey
      await this.options.rpc.assertExpectedChain()
      const accessKey = await this.options.rpc.getAccessKey(active.address, publicKey)
      if (!accessKey) {
        throw new NativeTransferProviderError(4100, 'The active NEAR access key is not registered.')
      }
      if (accessKey.permission.kind !== 'full-access') {
        throw new NativeTransferProviderError(
          4200,
          'NEAR delegate actions require a full-access key.'
        )
      }
      const finalBlock = await this.options.rpc.getFinalBlock()
      const currentHeight = BigInt(finalBlock.height)
      const baseNonce = BigInt(accessKey.nonce)
      const filled = request.delegateActions.map((item, index) => {
        if (item.signerId !== undefined && item.signerId !== active.address) {
          throw new NativeTransferProviderError(4100, 'The requested NEAR signer is not active.')
        }
        const nonce = item.nonce ?? (baseNonce + BigInt(index) + 1n).toString()
        const maxBlockHeight = item.maxBlockHeight ?? (currentHeight + 2000n).toString()
        return Object.freeze({ ...item, nonce, maxBlockHeight })
      })
      let previousNonce = baseNonce
      const seenNonces = new Set<string>()
      for (const item of filled) {
        const nonce = BigInt(item.nonce)
        const maxBlockHeight = BigInt(item.maxBlockHeight)
        if (nonce <= baseNonce || nonce <= previousNonce || seenNonces.has(item.nonce)) {
          throw new NativeTransferProviderError(-32602, 'NEAR delegate nonce is invalid.')
        }
        if (maxBlockHeight <= currentHeight || maxBlockHeight > currentHeight + 10000n) {
          throw new NativeTransferProviderError(
            -32602,
            'NEAR delegate max block height is invalid.'
          )
        }
        previousNonce = nonce
        seenNonces.add(item.nonce)
      }
      const prepared: PreparedSigningCommand[] = []
      try {
        for (const item of filled) {
          const delegateAction = Object.freeze({
            chainId: active.context.chainAccount.scope.chainId,
            accountIndex: active.context.accountIndex,
            signerId: active.address,
            receiverId: item.receiverId,
            actions: encodeNearSigningActions(item.actions),
            nonce: item.nonce,
            maxBlockHeight: item.maxBlockHeight
          })
          prepared.push(
            await this.options.signer.prepare(active.reference.walletId, {
              kind: 'near-delegate-action',
              chainId: active.context.chainAccount.scope.chainId,
              accountIndex: active.context.accountIndex,
              delegateAction
            })
          )
        }
        const results = await confirmNativeDAppSigningBatch(
          {
            ...this.options,
            loadAuthorizedAccount: origin => this.loadExecutionAccount(origin)
          },
          active,
          prepared,
          {
            origin,
            tabInfo,
            action: 'nearDelegateAction',
            inActiveOperation: true,
            executionMode: active.executionIdentity.mode,
            matchesSigner: prepared.every(
              command =>
                command.summary.schema === 'near.delegate-action.v1' &&
                command.summary.fields.signerId === active.address
            )
          }
        )
        const signedDelegateActions = results.map(result => {
          if (result.kind !== 'signed-payload' || result.payload.encoding !== 'base64') {
            throw new Error('NEAR signer returned an invalid delegate action result')
          }
          return result.payload.value
        })
        return Object.freeze({ signedDelegateActions: Object.freeze(signedDelegateActions) })
      } catch (error) {
        await Promise.all(
          prepared.map(command =>
            this.options.signer.cancel(active.reference.walletId, command.commandId).catch(() => {})
          )
        )
        throw error
      }
    })
  }

  private signingContext(
    active: Awaited<ReturnType<BackgroundNearDAppHandler['loadExecutionAccount']>>,
    origin: string,
    tabInfo: NativeTransferDAppTabInfo
  ): TrustedSigningScope<'near'> {
    return {
      active,
      options: {
        ...this.options,
        loadAuthorizedAccount: origin => this.loadExecutionAccount(origin)
      },
      origin,
      tabInfo
    }
  }

  private async signMessage(
    request: NearMessageRequest,
    origin: string,
    tabInfo: NativeTransferDAppTabInfo
  ): Promise<Readonly<Record<string, string>>> {
    const active = await this.loadExecutionAccount(origin)
    if (!supportsNativeMessage(active.context.keyDomainSource, 'near')) {
      throw new NativeTransferProviderError(
        4200,
        'NEAR message signing is not available for this account.'
      )
    }
    await this.options.rpc.assertExpectedChain()
    const accessKey = await this.options.rpc.getAccessKey(active.address, active.context.publicKey)
    if (!accessKey) {
      throw new NativeTransferProviderError(4100, 'The active NEAR access key is not registered.')
    }
    if (accessKey.permission.kind !== 'full-access') {
      throw new NativeTransferProviderError(4200, 'NEAR dApp messages require a full-access key.')
    }
    return getTrustedChainAdapter({
      family: 'near',
      capability: 'signing',
      scope: this.signingContext(active, origin, tabInfo)
    }).signing.signMessage(request)
  }
}
