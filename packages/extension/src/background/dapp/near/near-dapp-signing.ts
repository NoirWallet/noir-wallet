import {
  nearDAppMessageSigningKind,
  nearDAppTransactionSigningKind,
  type NearDAppExecutionIdentity
} from '@/core/accounts/execution-identity'
import type { MessageSigning, TransactionSigning } from '@/core/chains/contracts/signing'
import type { PreparedSigningCommand } from '@/core/keyring/ports'
import {
  encodeNearSigningActions,
  type NearMessageRequest,
  type NearTransactionRequest
} from '@/core/chains/near/near-dapp-codecs'
import type { ActiveNearTransferContext } from '../../chains/near/near-transfer-controller'
import {
  confirmNativeDAppSigning,
  type AuthorizedNativeAccount,
  type NativeTransferDAppTabInfo
} from '../native-transfer-dapp-handler'
import type { BackgroundNearDAppHandlerOptions } from './near-dapp-handler'

interface NearSigningContext {
  readonly active: AuthorizedNativeAccount<ActiveNearTransferContext> & {
    readonly executionIdentity: NearDAppExecutionIdentity
  }
  readonly options: BackgroundNearDAppHandlerOptions
  readonly origin: string
  readonly tabInfo: NativeTransferDAppTabInfo
}

/** Broadcast batches wait for approvals outside the account lock and support refresh. */
export interface NearDAppSigningApproval {
  readonly inActiveOperation?: boolean
  readonly approvalData?: (command: PreparedSigningCommand) => Record<string, unknown>
  readonly assertReady?: () => Promise<void>
  readonly onDecided?: (decision: {
    readonly approved: boolean
    readonly requestId: string
  }) => Promise<void>
  readonly refreshState?: () => Promise<{ readonly nonce: string; readonly blockHash: string }>
  /** Applies the staged refresh once its replacement command becomes the displayed review. */
  readonly commitRefresh?: () => void
}

function signingScope(active: NearSigningContext['active']) {
  return {
    chainId: active.context.chainAccount.scope.chainId,
    accountIndex: active.context.accountIndex
  }
}

export const nearDAppSigning = {
  async signMessage({ active, options, origin, tabInfo }, request) {
    const { mode } = active.executionIdentity
    const scope = signingScope(active)
    const prepared = await options.signer.prepare(active.reference.walletId, {
      kind: nearDAppMessageSigningKind(mode),
      ...scope,
      request: Object.freeze({ ...scope, accountId: active.address, ...request })
    })
    const result = await confirmNativeDAppSigning(options, active, prepared, {
      origin,
      tabInfo,
      action: 'nearMessage',
      executionMode: mode,
      matchesSigner:
        prepared.summary.schema === 'near.nep413-message.v1' &&
        prepared.summary.fields.signerId === active.address
    })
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
  },
  async signTransaction(
    { active, options, origin, tabInfo },
    { request, nonce, blockHash, approval }
  ) {
    const { mode } = active.executionIdentity
    const scope = signingScope(active)
    const prepareCommand = (nonce: string, blockHash: string) =>
      options.signer.prepare(active.reference.walletId, {
        kind: nearDAppTransactionSigningKind(mode),
        ...scope,
        transaction: Object.freeze({
          ...scope,
          signerId: active.address,
          receiverId: request.receiverId,
          nonce,
          blockHash,
          actions: encodeNearSigningActions(request.actions)
        })
      })
    const prepared = await prepareCommand(nonce, blockHash)
    const result = await confirmNativeDAppSigning(options, active, prepared, {
      origin,
      tabInfo,
      action: 'nearTransaction',
      inActiveOperation: approval?.inActiveOperation ?? true,
      executionMode: mode,
      matchesSigner:
        prepared.summary.schema === 'near.transaction.v1' &&
        prepared.summary.fields.signerId === active.address,
      ...(approval?.approvalData ? { approvalData: approval.approvalData } : {}),
      ...(approval?.assertReady ? { assertReady: approval.assertReady } : {}),
      ...(approval?.onDecided ? { onDecided: approval.onDecided } : {}),
      ...(approval?.refreshState
        ? {
            // A refresh re-reads chain state, then signs the command built from it.
            reprepare: async () => {
              const state = await approval.refreshState!()
              return prepareCommand(state.nonce, state.blockHash)
            }
          }
        : {}),
      ...(approval?.commitRefresh ? { commitReview: approval.commitRefresh } : {})
    })
    if (result.kind !== 'signed-payload' || result.payload.encoding !== 'base64') {
      throw new Error('NEAR signer returned an invalid transaction result')
    }
    return result.payload.value
  }
} satisfies MessageSigning<
  NearSigningContext,
  NearMessageRequest,
  {
    readonly accountId: string
    readonly publicKey: string
    readonly signature: string
    readonly state?: string
  }
> &
  TransactionSigning<
    NearSigningContext,
    {
      readonly request: NearTransactionRequest
      readonly nonce: string
      readonly blockHash: string
      readonly approval?: NearDAppSigningApproval
    }
  >
