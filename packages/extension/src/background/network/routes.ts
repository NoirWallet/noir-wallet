import { listRoutes } from './handlers/list'
import { selectionRoutes } from './handlers/selection'
import { syncRoutes } from './handlers/sync'
import { walletRoutes } from './handlers/wallet'
import { votingRoutes } from './handlers/voting'
import { settingsRoutes } from './handlers/settings'
import { privacyRoutes } from './handlers/privacy'
import { transferRoutes } from './handlers/transfer'
import { accessKeyRoutes } from './handlers/access-key'
import { namedAccountRoutes } from './handlers/named-account'

export const networkRuntimeRoutes = [
  ...listRoutes,
  ...selectionRoutes,
  ...syncRoutes,
  ...walletRoutes,
  ...votingRoutes,
  ...settingsRoutes,
  ...privacyRoutes,
  ...transferRoutes,
  ...accessKeyRoutes,
  ...namedAccountRoutes
] as const
