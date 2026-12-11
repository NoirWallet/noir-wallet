import { createdRoutes } from './handlers/created'
import { renameRoutes } from './handlers/rename'
import { removeRoutes } from './handlers/remove'
import { resetRoutes } from './handlers/reset'
import { reconcileRoutes } from './handlers/reconcile'
import { clearInitRoutes } from './handlers/clear-init'
import { unlockRoutes } from './handlers/unlock'
import { lockRoutes } from './handlers/lock'
import { autoLockRoutes } from './handlers/auto-lock'
import { stateRoutes } from './handlers/state'
import { initializationRoutes } from './handlers/initialization'
import { unlockSuccessRoutes } from './handlers/unlock-success'
import { presenceRoutes } from './handlers/presence'

export const walletRuntimeRoutes = [
  ...createdRoutes,
  ...renameRoutes,
  ...removeRoutes,
  ...resetRoutes,
  ...reconcileRoutes,
  ...clearInitRoutes,
  ...unlockRoutes,
  ...lockRoutes,
  ...autoLockRoutes,
  ...stateRoutes,
  ...initializationRoutes,
  ...unlockSuccessRoutes,
  ...presenceRoutes
] as const
