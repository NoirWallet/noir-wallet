import { useSearchParams } from 'react-router-dom'

export function useAccountRoute() {
  const [params] = useSearchParams()
  return {
    walletId: params.get('walletId'),
    accountId: params.get('accountId'),
    requestedChain: params.get('chain')
  }
}
