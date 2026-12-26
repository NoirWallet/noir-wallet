export function readNetworksRoute(params: URLSearchParams): {
  readonly walletId: string | null
  readonly accountId: string | null
  readonly add: string | null
  readonly guide: boolean
} {
  return {
    walletId: params.get('walletId'),
    accountId: params.get('accountId'),
    add: params.get('add'),
    guide: params.get('guide') === 'v1'
  }
}
