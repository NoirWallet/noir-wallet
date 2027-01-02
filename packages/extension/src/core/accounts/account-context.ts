export interface WalletAccountContext {
  readonly walletId: string
  readonly accountId: string
}

export type AccountContextInvalidation =
  | Readonly<{ mode: 'scope'; scope: WalletAccountContext }>
  | Readonly<{ mode: 'except'; scope: WalletAccountContext }>
