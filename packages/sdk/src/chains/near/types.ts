export type NearProviderListener = (value: unknown) => void

export interface NearSignInResult {
  readonly accountId: string
  readonly accessKey: { readonly publicKey: string }
}

/** OKX-compatible function-call action used by the injected NEAR provider. */
export interface NearFunctionCallAction {
  readonly methodName: string
  readonly args: Readonly<Record<string, unknown>>
  readonly gas: string
  readonly deposit: string
}

export interface NearWalletSelectorFunctionCallAction {
  readonly type: 'FunctionCall'
  readonly params: NearFunctionCallAction
}

export interface NearTransferAction {
  readonly type: 'Transfer'
  readonly params: { readonly deposit: string }
}

export type NearAction =
  | NearFunctionCallAction
  | NearWalletSelectorFunctionCallAction
  | NearTransferAction

export interface NearTransactionRequest {
  readonly receiverId: string
  readonly actions: readonly NearAction[]
}

export interface NearTransactionBatchRequest {
  readonly transactions: readonly NearTransactionRequest[]
}

export interface NearSignedTransactionBatch {
  readonly txs: readonly { readonly signedTx: string }[]
}

export type NearChainId = 'near:mainnet' | 'near:testnet'

export interface NearBroadcastResult {
  readonly transaction: {
    readonly hash: string
  }
}

export interface NearSignMessageParams {
  readonly message: string
  readonly recipient: string
  readonly nonce: Uint8Array
  readonly callbackUrl?: string
  readonly state?: string
}

export interface NearSignedMessage {
  readonly accountId: string
  readonly publicKey: string
  readonly signature: string
  readonly state?: string
}

/**
 * Noir Wallet's OKX-compatible NEAR injected provider.
 * `getNetwork` reports the wallet's active chain when present. Callers must
 * check that `getNetwork` exists before calling it. `signTransaction` returns
 * signed bytes for the dApp to broadcast. `signAndSendTransaction` signs and
 * broadcasts through the wallet. Balance reads stay on the dApp's NEAR RPC.
 */
export interface NearProvider {
  requestSignIn(): Promise<NearSignInResult>
  /**
   * Account IDs explicitly authorized for this site. The current account is first.
   * Returns [] when the current account is unauthorized.
   */
  getAccounts(): Promise<readonly string[]>
  /**
   * Active wallet chain. This read does not request authorization.
   * Optional on older wallets. Callers must check that it exists before calling it.
   */
  getNetwork?(): Promise<NearChainId>
  signOut(): Promise<void>
  isSignedIn(): boolean
  getAccountId(): string | null
  signTransaction(params: NearTransactionRequest): Promise<string>
  requestSignTransactions(params: NearTransactionBatchRequest): Promise<NearSignedTransactionBatch>
  signAndSendTransaction(params: NearTransactionRequest): Promise<NearBroadcastResult>
  signMessage(params: NearSignMessageParams): Promise<NearSignedMessage>
  on(event: 'signIn' | 'signOut' | 'accountChanged', handler: NearProviderListener): NearProvider
  removeListener(
    event: 'signIn' | 'signOut' | 'accountChanged',
    handler: NearProviderListener
  ): NearProvider
}

export interface DetectNearProviderOptions {
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
}
