export function readReceiveRoute(params: URLSearchParams): {
  readonly mode: string | null
  readonly walletId: string | null
  readonly accountId: string | null
} {
  return {
    mode: params.get('mode'),
    walletId: params.get('walletId'),
    accountId: params.get('accountId')
  }
}
