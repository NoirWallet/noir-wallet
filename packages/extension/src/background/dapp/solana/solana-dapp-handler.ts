import { keySourceSupportsChainFamily } from '@/core/accounts/application/key-source-chain-policy'
import { supportsNativeMessage } from '@/core/wallet/execution-capability'
import {
  NativeTransferProviderError,
  type NativeTransferDAppRuntimeMethod,
  type SolanaDAppRuntimeMethod
} from '@/core/dapp/native-transfer-provider'
import { parseCanonicalBase64 } from '@/infrastructure/chains/solana/solana-rpc-codecs'
import { solanaTransactionNetworkAdapter } from '@/infrastructure/chains/solana/solana-transaction-network-adapter'
import { waitForSolanaCommitment } from '@/services/chains/solana/solana-transaction-monitor'
import type {
  SolanaBroadcastOptions,
  SolanaBroadcastRpc,
  SolanaReadRpc,
  SolanaRpcCommitment
} from '@/infrastructure/chains/solana/solana-rpc-types'
import type { SolanaMultichainSigningClient } from '@/infrastructure/keyring/multichain/solana-signing-client'
import {
  assertNativeAuthorization,
  type AuthorizedNativeAccount,
  type NativeDAppSigningOptions,
  type ActiveNativeTransferContext,
  type NativeTransferDAppTabInfo
} from '../native-transfer-dapp-handler'
import { getTrustedChainAdapter } from '../../chains/index'
import type {
  DAppSessionAccountProposal,
  DAppSessionAccountSelection
} from '../dapp-session-accounts'

const MAXIMUM_TRANSACTION_BYTES = 1_232

interface SolanaDAppTransactionOptions extends SolanaBroadcastOptions {
  readonly commitment?: SolanaRpcCommitment
}

export interface SolanaDAppRequest {
  readonly method: SolanaDAppRuntimeMethod
  readonly params?: readonly unknown[]
}

export interface BackgroundSolanaDAppHandlerOptions extends NativeDAppSigningOptions<
  ActiveNativeTransferContext,
  'solanaTransaction' | 'solanaMessage'
> {
  readonly signer: Pick<SolanaMultichainSigningClient, 'prepare' | 'confirm' | 'cancel'>
  readonly rpc: Pick<SolanaBroadcastRpc, 'broadcastSignedTransaction'> &
    Pick<SolanaReadRpc, 'getSignatureStatus'>
}

function parseTransactionOptions(
  value: unknown,
  allowSendOptions: boolean
): SolanaDAppTransactionOptions | undefined {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new NativeTransferProviderError(-32602, 'Solana transaction options are invalid.')
  }
  const allowedKeys = allowSendOptions
    ? ['preflightCommitment', 'minContextSlot', 'commitment', 'skipPreflight', 'maxRetries']
    : ['preflightCommitment', 'minContextSlot']
  if (Object.keys(value).some(key => !allowedKeys.includes(key))) {
    throw new NativeTransferProviderError(-32602, 'Solana transaction options are invalid.')
  }
  const readCommitment = (key: 'preflightCommitment' | 'commitment') => {
    const commitment = Reflect.get(value, key)
    if (
      commitment !== undefined &&
      commitment !== 'processed' &&
      commitment !== 'confirmed' &&
      commitment !== 'finalized'
    ) {
      throw new NativeTransferProviderError(-32602, 'Solana transaction commitment is invalid.')
    }
    return commitment as SolanaRpcCommitment | undefined
  }
  const readInteger = (key: 'minContextSlot' | 'maxRetries') => {
    const number = Reflect.get(value, key)
    if (number !== undefined && (!Number.isSafeInteger(number) || (number as number) < 0)) {
      throw new NativeTransferProviderError(-32602, `Solana ${key} is invalid.`)
    }
    return number as number | undefined
  }
  const preflightCommitment = readCommitment('preflightCommitment')
  const minContextSlot = readInteger('minContextSlot')
  const commitment = allowSendOptions ? readCommitment('commitment') : undefined
  const skipPreflight = Reflect.get(value, 'skipPreflight')
  if (skipPreflight !== undefined && typeof skipPreflight !== 'boolean') {
    throw new NativeTransferProviderError(-32602, 'Solana skipPreflight is invalid.')
  }
  const maxRetries = allowSendOptions ? readInteger('maxRetries') : undefined
  return Object.freeze({
    ...(preflightCommitment === undefined ? {} : { preflightCommitment }),
    ...(minContextSlot === undefined ? {} : { minContextSlot }),
    ...(commitment === undefined ? {} : { commitment }),
    ...(allowSendOptions && skipPreflight !== undefined ? { skipPreflight } : {}),
    ...(maxRetries === undefined ? {} : { maxRetries })
  })
}

function parseTransactionParameter(
  params: readonly unknown[] | undefined,
  allowSendOptions = false
): { readonly transaction: string; readonly options?: SolanaDAppTransactionOptions } {
  if (
    !Array.isArray(params) ||
    params.length < 1 ||
    params.length > 2 ||
    typeof params[0] !== 'string'
  ) {
    throw new NativeTransferProviderError(
      -32602,
      'Solana transaction signing requires one canonical base64 transaction.'
    )
  }
  try {
    parseCanonicalBase64(params[0], MAXIMUM_TRANSACTION_BYTES, 'Solana transaction')
  } catch {
    throw new NativeTransferProviderError(-32602, 'Solana transaction is invalid.')
  }
  const options = parseTransactionOptions(params[1], allowSendOptions)
  return Object.freeze({ transaction: params[0], ...(options === undefined ? {} : { options }) })
}

function parseTransactionListParameter(params: readonly unknown[] | undefined): readonly string[] {
  if (!Array.isArray(params) || params.length !== 1 || !Array.isArray(params[0])) {
    throw new NativeTransferProviderError(
      -32602,
      'Solana batch signing requires one transaction array.'
    )
  }
  if (params[0].length === 0 || params[0].length > 16) {
    throw new NativeTransferProviderError(-32602, 'Solana batch size must be between 1 and 16.')
  }
  return Object.freeze(
    params[0].map(transaction => parseTransactionParameter([transaction]).transaction)
  )
}

function parseMessageParameter(params: readonly unknown[] | undefined): Uint8Array {
  if (!Array.isArray(params) || params.length !== 1 || typeof params[0] !== 'string') {
    throw new NativeTransferProviderError(-32602, 'Solana message signing requires base64 bytes.')
  }
  try {
    return parseCanonicalBase64(params[0], 256 * 1024, 'Solana message')
  } catch {
    throw new NativeTransferProviderError(-32602, 'Solana message is invalid.')
  }
}

export class BackgroundSolanaDAppHandler {
  constructor(private readonly options: BackgroundSolanaDAppHandlerOptions) {}

  async request(
    request: SolanaDAppRequest,
    origin: string,
    tabInfo: NativeTransferDAppTabInfo
  ): Promise<unknown> {
    if (request.method === 'signTransaction' || request.method === 'signAndSendTransaction') {
      const parsed = parseTransactionParameter(
        request.params,
        request.method === 'signAndSendTransaction'
      )
      return this.signTransaction(
        await this.options.loadAuthorizedAccount(origin),
        parsed.transaction,
        origin,
        request.method === 'signAndSendTransaction',
        parsed.options,
        tabInfo
      )
    }
    if (request.method === 'signAllTransactions') {
      const transactions = parseTransactionListParameter(request.params)
      const active = await this.options.loadAuthorizedAccount(origin)
      const signed: string[] = []
      for (const transaction of transactions) {
        signed.push(
          await this.signTransaction(active, transaction, origin, false, undefined, tabInfo)
        )
      }
      return Object.freeze(signed)
    }
    if (request.method === 'signMessage') {
      return this.signMessage(parseMessageParameter(request.params), origin, tabInfo)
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

  private async signTransaction(
    active: AuthorizedNativeAccount,
    transaction: string,
    origin: string,
    broadcast: boolean,
    transactionOptions: SolanaDAppTransactionOptions | undefined,
    tabInfo: NativeTransferDAppTabInfo
  ): Promise<string> {
    if (!keySourceSupportsChainFamily(active.context.keyDomainSource, 'solana')) {
      throw new NativeTransferProviderError(
        4200,
        'Solana transaction signing is not available for this account.'
      )
    }
    const signedTransaction = await getTrustedChainAdapter({
      family: 'solana',
      capability: 'signing',
      scope: { active, options: this.options, origin, tabInfo }
    }).signing.signTransaction(transaction)
    if (!broadcast) return signedTransaction
    const { commitment, ...broadcastOptions } = transactionOptions ?? {}
    const signature = await this.options.runActiveOperation(async () => {
      assertNativeAuthorization(active, await this.options.loadAuthorizedAccount(origin))
      await tabInfo.sourceDocument?.check()
      return solanaTransactionNetworkAdapter.submitSignedTransaction(
        this.options.rpc,
        signedTransaction,
        undefined,
        broadcastOptions
      )
    })
    if (commitment) await waitForSolanaCommitment(this.options.rpc, signature, commitment)
    return signature
  }

  private async signMessage(
    message: Uint8Array,
    origin: string,
    tabInfo: NativeTransferDAppTabInfo
  ): Promise<Readonly<Record<string, string>>> {
    const active = await this.options.loadAuthorizedAccount(origin)
    if (!supportsNativeMessage(active.context.keyDomainSource, 'solana')) {
      throw new NativeTransferProviderError(
        4200,
        'Solana message signing is not available for this account.'
      )
    }
    return getTrustedChainAdapter({
      family: 'solana',
      capability: 'signing',
      scope: { active, options: this.options, origin, tabInfo }
    }).signing.signMessage(message)
  }
}
