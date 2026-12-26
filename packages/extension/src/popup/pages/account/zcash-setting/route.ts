export function readZcashSettingsRoute(params: URLSearchParams): {
  readonly walletId: string | null
  readonly accountId: string | null
} {
  return {
    walletId: params.get('walletId'),
    accountId: params.get('accountId')
  }
}
