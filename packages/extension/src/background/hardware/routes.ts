import { provisioningRoutes } from './handlers/provisioning'
import { ledgerConnectRoutes } from './handlers/ledger-connect'
import { ledgerSignRoutes } from './handlers/ledger-sign'
import { vendorRoutes } from './handlers/vendor'
import { pcztRoutes } from './handlers/pczt'
import { signResultRoutes } from './handlers/sign-result'
import { keystoneRoutes } from './handlers/keystone'

export const hardwareRuntimeRoutes = [
  ...provisioningRoutes,
  ...ledgerConnectRoutes,
  ...ledgerSignRoutes,
  ...vendorRoutes,
  ...pcztRoutes,
  ...signResultRoutes,
  ...keystoneRoutes
] as const
