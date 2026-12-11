import {
  NEAR_ACCESS_KEY_MESSAGE_TYPES,
  handleNearAccessKeyMessage
} from './near-access-key-messages'
import { handleNearNamedAccountMessage } from './near-account-messages'
import { refreshPinnedNearIdentityAfterCreation } from './near-named-account'
import { runtimeFailure } from '@/background/runtime/response'
import type { MessageHandler, MessageHandlers } from '../../message-dispatch'

export function createNearAccountHandlers(synchronizeNetworkMetadata: () => Promise<void>) {
  const namedAccount: MessageHandler = (message, _sender, respond) => {
    void handleNearNamedAccountMessage(message)
      .then(result => refreshPinnedNearIdentityAfterCreation(result, synchronizeNetworkMetadata))
      .then(result => respond(result))
      .catch(() => respond(runtimeFailure('unavailable')))
    return true
  }
  const accessKey: MessageHandler = (message, sender, respond) => {
    void handleNearAccessKeyMessage(message, sender)
      .then(body => {
        if ('error' in body) respond(runtimeFailure(body.error))
        else respond(body.result)
      })
      .catch(() => respond(runtimeFailure('internal')))
    return true
  }
  return {
    'network/named-account|check|near': namedAccount,
    'network/named-account|create|near': namedAccount,
    'network/named-account|status|near': namedAccount,
    'network/named-account|abandon|near': namedAccount,
    ...Object.fromEntries(NEAR_ACCESS_KEY_MESSAGE_TYPES.map(type => [type, accessKey]))
  } satisfies MessageHandlers
}
