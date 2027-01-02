import { lazy } from 'react'
import type { AccountNetworksView } from '@/services/account/account-networks-client'

const approvals = new Map([
  [
    'ledger',
    lazy(() =>
      import('./ledger-approval/LedgerDappApproval').then(module => ({
        default: module.LedgerDappApproval
      }))
    )
  ]
])

export function inlineApprovalFor(source: AccountNetworksView['walletSource'] | undefined) {
  return source?.kind === 'hardware' ? approvals.get(source.hardware.vendor) : undefined
}
