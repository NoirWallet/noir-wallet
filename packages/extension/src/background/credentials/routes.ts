import { passwordRoutes } from './handlers/password'
import { softwareRoutes } from './handlers/software'
import { privateKeyRoutes } from './handlers/private-key'
import { revealRoutes } from './handlers/reveal'
import { backupRoutes } from './handlers/backup'

export const credentialsRuntimeRoutes = [
  ...passwordRoutes,
  ...softwareRoutes,
  ...privateKeyRoutes,
  ...revealRoutes,
  ...backupRoutes
] as const
