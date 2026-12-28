export interface CurrentDAppEvmNetworkSelectionContext {
  readonly origin: string
  readonly walletId: string
  readonly accountId: string
  readonly networkMode: string
  readonly activeChainId: string
  readonly authorizationRevision: number
  readonly authorizationSnapshot: string
  readonly unlockEpoch: string
  readonly runtimeKey: string
}

export interface CurrentDAppEvmNetworkState {
  readonly origin: string
  readonly activeChainId: string
  readonly options: readonly Readonly<{
    chainId: string
    displayName: string
    iconChain: string
    requiresApproval: boolean
  }>[]
  readonly selectionContext: CurrentDAppEvmNetworkSelectionContext
}
