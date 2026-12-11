import { identityRoutes } from './handlers/identity'
import { addressTypeRoutes } from './handlers/address-type'

export const bitcoinRuntimeRoutes = [...identityRoutes, ...addressTypeRoutes] as const
