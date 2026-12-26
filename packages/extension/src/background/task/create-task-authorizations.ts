import { walletStorageRepository } from '../bootstrap/context'
import { loadActiveTaskPeaScope, TaskAuthorizationManager } from './task-authorizations'

export function createTaskAuthorizations(): TaskAuthorizationManager {
  return new TaskAuthorizationManager({
    loadScope: () => loadActiveTaskPeaScope(walletStorageRepository)
  })
}
