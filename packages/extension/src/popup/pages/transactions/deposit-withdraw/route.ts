export function isWithdrawTransferRoute(params: URLSearchParams): boolean {
  const intent = params.get('intent')
  return intent === 'withdraw' || (!intent && params.get('from') === 'private')
}
