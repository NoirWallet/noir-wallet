import { readShieldEntry } from '@/services/shield/provider-registry'

export type ShieldReceiveEntry = ReturnType<typeof readShieldEntry>

export function readShieldReceiveRoute(params: URLSearchParams) {
  return {
    walletId: params.get('walletId'),
    accountId: params.get('accountId'),
    entry: readShieldEntry(params)
  }
}
