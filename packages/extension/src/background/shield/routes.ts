import { accountRoutes } from './handlers/account'
import { fundingRoutes } from './handlers/funding'
import { nativeZecRoutes } from './handlers/native-zec'

export const shieldRuntimeRoutes = [...accountRoutes, ...fundingRoutes, ...nativeZecRoutes] as const
