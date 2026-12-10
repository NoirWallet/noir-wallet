import {
  NEAR_ACCESS_KEY_MESSAGE_TYPES,
  handleNearAccessKeyMessage
} from './near-access-key-messages'
import { handleNearNamedAccountMessage } from './near-account-messages'
import { refreshPinnedNearIdentityAfterCreation } from './near-named-account'
import type { MessageHandler, MessageHandlers } from '../message-dispatch'

export function createNearAccountHandlers(synchronizeNetworkMetadata: () => Promise<void>) {
  const namedAccount: MessageHandler = (message, _sender, respond) => {
    void handleNearNamedAccountMessage(message)
      .then(result => refreshPinnedNearIdentityAfterCreation(result, synchronizeNetworkMetadata))
      .then(result => respond({ result }))
      .catch(() => respond({ error: 'unavailable' }))
    return true
  }
  const accessKey: MessageHandler = (message, sender, respond) => {
    void handleNearAccessKeyMessage(message, sender)
      .then(respond)
      .catch(() => respond({ error: 'internal' }))
    return true
  }
  return {
    NEAR_NAMED_ACCOUNT_CHECK: namedAccount,
    NEAR_NAMED_ACCOUNT_CREATE: namedAccount,
    NEAR_NAMED_ACCOUNT_STATUS: namedAccount,
    NEAR_NAMED_ACCOUNT_ABANDON: namedAccount,
    ...Object.fromEntries(NEAR_ACCESS_KEY_MESSAGE_TYPES.map(type => [type, accessKey]))
  } satisfies MessageHandlers
}
