import { readRoutes } from './handlers/read'
import { monitorRoutes } from './handlers/monitor'
import { recordRoutes } from './handlers/record'
import { clearRoutes } from './handlers/clear'

export const activityRuntimeRoutes = [
  ...readRoutes,
  ...monitorRoutes,
  ...recordRoutes,
  ...clearRoutes
] as const
