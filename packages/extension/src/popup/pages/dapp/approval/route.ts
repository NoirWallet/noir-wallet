export function readApprovalRoute(params: URLSearchParams): {
  readonly requestId: string | null
  readonly fundingComplete: boolean
} {
  return {
    requestId: params.get('requestId'),
    fundingComplete: params.get('fundingComplete') === '1'
  }
}
