export function readAssetDetailRoute(params: URLSearchParams): {
  readonly assetId: string | null
  readonly domain: string | null
  readonly history: string | null
  readonly mode: string | null
  readonly view: string | null
  readonly fundingSource: string | null
} {
  return {
    assetId: params.get('assetId'),
    domain: params.get('domain'),
    history: params.get('history'),
    mode: params.get('mode'),
    view: params.get('view'),
    fundingSource: params.get('fundingSource')
  }
}
