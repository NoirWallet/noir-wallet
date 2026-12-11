import { targetsRoutes } from './handlers/targets'

export const receiveRuntimeRoutes = [...targetsRoutes] as const
