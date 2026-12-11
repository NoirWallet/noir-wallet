import { switchRoutes } from './handlers/switch'
import { addRoutes } from './handlers/add'
import { removeRoutes } from './handlers/remove'
import { renameRoutes } from './handlers/rename'
import { pinRoutes } from './handlers/pin'
import { hideRoutes } from './handlers/hide'
import { inspectZcashHistoryRoutes } from './handlers/inspect-zcash-history'
import { switchedRoutes } from './handlers/switched'
import { assetsRoutes } from './handlers/assets'
import { bitcoinBalancesRoutes } from './handlers/bitcoin-balances'
import { rootRoutes } from './handlers/root'
import { userRoutes } from './handlers/user'
import { assetsUpdatedRoutes } from './handlers/assets-updated'

export const accountRuntimeRoutes = [
  ...switchRoutes,
  ...addRoutes,
  ...removeRoutes,
  ...renameRoutes,
  ...pinRoutes,
  ...hideRoutes,
  ...inspectZcashHistoryRoutes,
  ...switchedRoutes,
  ...assetsRoutes,
  ...bitcoinBalancesRoutes,
  ...rootRoutes,
  ...userRoutes,
  ...assetsUpdatedRoutes
] as const
