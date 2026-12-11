import { connectionsRoutes } from './handlers/connections'
import { approvalsRoutes } from './handlers/approvals'
import { requestRoutes } from './handlers/request'
import { approvalResultRoutes } from './handlers/approval-result'
import { feeRoutes } from './handlers/fee'
import { walletChoiceRoutes } from './handlers/wallet-choice'

export const dappRuntimeRoutes = [
  ...connectionsRoutes,
  ...approvalsRoutes,
  ...requestRoutes,
  ...approvalResultRoutes,
  ...feeRoutes,
  ...walletChoiceRoutes
] as const
