export function readWithdrawRoute(params: URLSearchParams): {
  readonly assetId: string | null
  readonly entry: string | null
  readonly from: string
  readonly to: string
  readonly mode: string
} {
  return {
    assetId: params.get('assetId'),
    entry: params.get('entry'),
    from: params.get('from') ?? 'private',
    to: params.get('to') ?? 'public',
    mode: params.get('mode') ?? 'private'
  }
}
