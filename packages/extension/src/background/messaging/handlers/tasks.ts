import { respondToAction } from '../types'
import { backgroundServices } from '../../bootstrap/services'
import { accountContextTransition } from '../../account/account-context-transition'

import type { RuntimeHandlerMap } from '../types'

export const tasksHandlers: RuntimeHandlerMap = {
  GET_TASK_AUTHORIZATIONS: (_message, _sender, sendResponse) => {
    backgroundServices.taskAuthorizations
      .list()
      .then(list => sendResponse({ list }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Task authorizations are unavailable'
        })
      )
    return true
  },
  HAS_TASKS: (_message, _sender, sendResponse) => {
    backgroundServices.taskAuthorizations
      .hasTasks()
      .then(hasTasks => sendResponse({ hasTasks }))
      .catch(error =>
        sendResponse({ error: error instanceof Error ? error.message : 'Tasks are unavailable' })
      )
    return true
  },
  REVOKE_TASK_AUTHORIZATION: (message, _sender, sendResponse) =>
    respondToAction(
      sendResponse,
      accountContextTransition.runActiveOperation(() =>
        backgroundServices.taskAuthorizations.revoke(message.accountKey, message.taskSequence)
      ),
      'Task authorization was not revoked'
    )
}
