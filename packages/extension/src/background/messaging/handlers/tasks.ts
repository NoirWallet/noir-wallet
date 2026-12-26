import { backgroundServices } from '../../bootstrap/services'
import { accountContextTransition } from '../../account/account-context-transition'

import type { RuntimeHandler, RuntimeHandlerMap } from '../types'

const handleGetTaskAuthorizations: RuntimeHandler = (_message, _sender, sendResponse) => {
  backgroundServices.taskAuthorizations
    .list()
    .then(list => sendResponse({ list }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Task authorizations are unavailable'
      })
    )
  return true
}

const handleHasTasks: RuntimeHandler = (_message, _sender, sendResponse) => {
  backgroundServices.taskAuthorizations
    .hasTasks()
    .then(hasTasks => sendResponse({ hasTasks }))
    .catch(error =>
      sendResponse({ error: error instanceof Error ? error.message : 'Tasks are unavailable' })
    )
  return true
}

const handleRevokeTaskAuthorization: RuntimeHandler = (message, _sender, sendResponse) => {
  accountContextTransition
    .runActiveOperation(() =>
      backgroundServices.taskAuthorizations.revoke(message.accountKey, message.taskSequence)
    )
    .then(() => sendResponse({ success: true }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Task authorization was not revoked'
      })
    )
  return true
}

export const tasksHandlers: RuntimeHandlerMap = {
  GET_TASK_AUTHORIZATIONS: handleGetTaskAuthorizations,
  HAS_TASKS: handleHasTasks,
  REVOKE_TASK_AUTHORIZATION: handleRevokeTaskAuthorization
}
