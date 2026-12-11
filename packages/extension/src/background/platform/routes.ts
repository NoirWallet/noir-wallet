import { displayModeRoutes } from './handlers/display-mode'
import { diagnosticLogRoutes } from './handlers/diagnostic-log'
import { analyticsRoutes } from './handlers/analytics'
import { logRoutes } from './handlers/log'
import { workerRoutes } from './handlers/worker'
import { keyringRoutes } from './handlers/keyring'
import { offscreenRoutes } from './handlers/offscreen'
import { updateRoutes } from './handlers/update'

export const platformRuntimeRoutes = [
  ...displayModeRoutes,
  ...diagnosticLogRoutes,
  ...analyticsRoutes,
  ...logRoutes,
  ...workerRoutes,
  ...keyringRoutes,
  ...offscreenRoutes,
  ...updateRoutes
] as const
