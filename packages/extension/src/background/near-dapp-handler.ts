import { keySourceSupportsChainFamily } from '@/core/accounts/application/key-source-chain-policy'
import {
  supportsNativeMessage,
  supportsNearDelegateAction
} from '@/core/wallet/execution-capability'
import { nearAccountStorageReserveYocto, parseNearAnyPublicKey } from '@/core/chains/near'
import {
  NativeTransferProviderError,
  parseNativeTransferNoParams,
  type NativeTransferDAppRuntimeMethod,
  type NearDAppRuntimeMethod
} from '@/core/dapp/native-transfer-provider'
import {
  nearMlDsaExtraExecutionGas,
  nearSignedBatchNativeRequiredYocto
} from '@/infrastructure/chains/near/near-network-fee'
import { formatNearBalanceShortage } from '@/infrastructure/chains/near/near-rpc-client'
import {
  NearRpcError,
  type NearCommitBroadcastRpc,
  type NearReadRpc
} from '@/infrastructure/chains/near/near-rpc-types'
import type { NearMultichainSigningClient } from '@/infrastructure/keyring/multichain/near-signing-client'
import type { PreparedSigningCommand } from '@/core/keyring/ports'
import {
  assertNativeAuthorization,
  confirmNativeDAppSigning,
  confirmNativeDAppSigningBatch,
  type NativeDAppSigningOptions,
  type AuthorizedNativeAccount,
  type NativeTransferDAppTabInfo
} from './native-transfer-dapp-handler'
import type { ActiveNearTransferContext } from './near-transfer-controller'
import {
  nearDAppMessageSigningKind,
  nearDAppTransactionSigningKind,
  type NearDAppExecutionIdentity
} from '@/core/accounts/execution-identity'
import type {
  DAppSessionAccountProposal,
  DAppSessionAccountSelection
} from './dapp-session-accounts'
import {
  encodeNearDAppFunctionArgs,
  parseNearDAppDelegateActions,
  parseNearDAppMessage,
  parseNearDAppTransaction,
  parseNearDAppTransactionBatch,
  type NearDelegateActionsRequest,
  type NearMessageRequest,
  type NearTransactionRequest
} from './near-dapp-codecs'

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
    tabInfo: NativeTransferDAppTabInfo,
    broadcast = false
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
      if (broadcast) {
        await this.assertNativeBalanceForBroadcast(active, requests)
      }
      const baseNonce = BigInt(accessKey.nonce)
      if (baseNonce + BigInt(requests.length) > MAXIMUM_U64) {
        throw new NativeTransferProviderError(
          4200,
          'The active NEAR access-key nonce is exhausted.'
        )
      }
      const signed: string[] = []
      for (const [index, request] of requests.entries()) {
        if (request.signerId !== undefined && request.signerId !== active.address) {
          throw new NativeTransferProviderError(4100, 'The requested NEAR signer is not active.')
        }
        const transaction = Object.freeze({
          chainId: active.context.chainAccount.scope.chainId,
          accountIndex: active.context.accountIndex,
          signerId: active.address,
          receiverId: request.receiverId,
          nonce: (baseNonce + BigInt(index) + 1n).toString(),
          blockHash: accessKey.blockHash,
          actions: Object.freeze(
            request.actions.map(action =>
              action.type === 'transfer'
                ? Object.freeze({ type: 'transfer' as const, depositYocto: action.deposit })
                : Object.freeze({
                    type: 'functionCall' as const,
                    methodName: action.methodName,
                    args: encodeNearDAppFunctionArgs(action.args),
                    gas: action.gas,
                    depositYocto: action.deposit
                  })
            )
          )
        })
        const prepared = await this.options.signer.prepare(active.reference.walletId, {
          kind: nearDAppTransactionSigningKind(active.executionIdentity.mode),
          chainId: active.context.chainAccount.scope.chainId,
          accountIndex: active.context.accountIndex,
          transaction
        })
        const result = await confirmNativeDAppSigning(
          {
            ...this.options,
            loadAuthorizedAccount: origin => this.loadExecutionAccount(origin)
          },
          active,
          prepared,
          {
            origin,
            tabInfo,
            action: 'nearTransaction',
            inActiveOperation: true,
            executionMode: active.executionIdentity.mode,
            matchesSigner:
              prepared.summary.schema === 'near.transaction.v1' &&
              prepared.summary.fields.signerId === active.address
          }
        )
        if (result.kind !== 'signed-payload' || result.payload.encoding !== 'base64') {
          throw new Error('NEAR signer returned an invalid transaction result')
        }
        signed.push(result.payload.value)
      }
      return Object.freeze({ signed: Object.freeze(signed), account: active })
    })
  }

  private async assertNativeBalanceForBroadcast(
    active: AuthorizedNativeAccount<ActiveNearTransferContext> & {
      readonly executionIdentity: NearDAppExecutionIdentity
    },
    requests: readonly NearTransactionRequest[]
  ): Promise<void> {
    const [account, gasPriceRaw, costs] = await Promise.all([
      this.options.rpc.getAccount(active.address),
      this.options.rpc.getGasPrice(),
      this.options.rpc.getNativeTransferCostConfig()
    ])
    if (!account) {
      throw new NativeTransferProviderError(4100, 'The active NEAR account is unavailable.')
    }
    const required = nearSignedBatchNativeRequiredYocto({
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
    if (BigInt(account.amountRaw) < required) {
      throw new NativeTransferProviderError(
        -32603,
        formatNearBalanceShortage(account.amountRaw, required.toString())
      )
    }
  }

  private async signAndSendTransactions(
    requests: readonly NearTransactionRequest[],
    origin: string,
    tabInfo: NativeTransferDAppTabInfo
  ): Promise<readonly Readonly<Record<string, unknown>>[]> {
    const { signed, account } = await this.signTransactions(requests, origin, tabInfo, true)
    const results: Readonly<Record<string, unknown>>[] = []
    for (const transaction of signed) {
      const result = await this.options.runActiveOperation(async () => {
        const current = await this.loadExecutionAccount(origin)
        assertNativeAuthorization(account, current)
        await tabInfo.sourceDocument?.check()
        try {
          return await this.options.rpc.broadcastSignedTransactionAndWait(transaction)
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

  private encodeDelegateActions(
    actions: NearTransactionRequest['actions']
  ): readonly Readonly<Record<string, unknown>>[] {
    return Object.freeze(
      actions.map(action =>
        action.type === 'transfer'
          ? Object.freeze({ type: 'transfer' as const, depositYocto: action.deposit })
          : Object.freeze({
              type: 'functionCall' as const,
              methodName: action.methodName,
              args: encodeNearDAppFunctionArgs(action.args),
              gas: action.gas,
              depositYocto: action.deposit
            })
      )
    )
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
            actions: this.encodeDelegateActions(item.actions),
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
    if (
      active.executionIdentity.mode === 'main' &&
      parseNearAnyPublicKey(active.context.publicKey).scheme === 'ml-dsa-65'
    ) {
      await this.options.rpc.assertExpectedChain()
      const accessKey = await this.options.rpc.getAccessKey(
        active.address,
        active.context.publicKey
      )
      if (!accessKey) {
        throw new NativeTransferProviderError(4100, 'The active NEAR access key is not registered.')
      }
      if (accessKey.permission.kind !== 'full-access') {
        throw new NativeTransferProviderError(4200, 'NEAR dApp messages require a full-access key.')
      }
    }
    const prepared = await this.options.signer.prepare(active.reference.walletId, {
      kind: nearDAppMessageSigningKind(active.executionIdentity.mode),
      chainId: active.context.chainAccount.scope.chainId,
      accountIndex: active.context.accountIndex,
      request: Object.freeze({
        chainId: active.context.chainAccount.scope.chainId,
        accountIndex: active.context.accountIndex,
        accountId: active.address,
        ...request
      })
    })
    const result = await confirmNativeDAppSigning(
      {
        ...this.options,
        loadAuthorizedAccount: origin => this.loadExecutionAccount(origin)
      },
      active,
      prepared,
      {
        origin,
        tabInfo,
        action: 'nearMessage',
        executionMode: active.executionIdentity.mode,
        matchesSigner:
          prepared.summary.schema === 'near.nep413-message.v1' &&
          prepared.summary.fields.signerId === active.address
      }
    )
    if (
      result.kind !== 'signature' ||
      result.signature.encoding !== 'base64' ||
      result.address !== active.address
    ) {
      throw new Error('NEAR signer returned an invalid message result')
    }
    return Object.freeze({
      accountId: active.address,
      publicKey: result.publicKey,
      signature: result.signature.value,
      ...(request.state === null ? {} : { state: request.state })
    })
  }
}
