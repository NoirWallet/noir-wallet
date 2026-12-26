export function readAddressListRoute(params: URLSearchParams): {
  readonly walletId: string | null
  readonly accountId: string | null
  readonly mode: string | null
  readonly chainId: string | null
  readonly fundingSource: string | null
} {
  return {
    walletId: params.get('walletId'),
    accountId: params.get('accountId'),
    mode: params.get('mode'),
    chainId: params.get('chainId'),
    fundingSource: params.get('fundingSource')
  }
}
