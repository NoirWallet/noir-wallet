export function readDepositRoute(params: URLSearchParams): {
  readonly assetId: string | null
  readonly entry: string | null
  readonly from: string
  readonly to: string
  readonly mode: string
} {
  return {
    assetId: params.get('assetId'),
    entry: params.get('entry'),
    from: params.get('from') ?? 'public',
    to: params.get('to') ?? 'private',
    mode: params.get('mode') ?? 'private'
  }
}
