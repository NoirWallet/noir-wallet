import { marketRoutes } from './handlers/market'

export const assetsRuntimeRoutes = [...marketRoutes] as const
