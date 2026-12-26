export function readExportPrivateKeyRoute(params: URLSearchParams): {
  readonly walletId: string
  readonly accountId: string
} {
  return {
    walletId: params.get('walletId') ?? '',
    accountId: params.get('accountId') ?? ''
  }
}
