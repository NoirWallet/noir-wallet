import type { MessageHandler, MessageHandlers } from '../message-dispatch'
import { createActivityClear } from './handlers/clear'
import { createActivityMonitor } from './handlers/monitor'
import { createActivityRead } from './handlers/read'
import { createTransactionRecord } from './handlers/record'
import type { ActivityMessageHandlerDeps } from './handlers/support'
import type { ActivityMessageType } from './message-types'

export type { ActivityMessageHandlerDeps } from './handlers/support'

export function createActivityMessageHandlers(deps: ActivityMessageHandlerDeps): MessageHandlers {
  return {
    ...createActivityRead(deps),
    ...createActivityMonitor(deps),
    ...createTransactionRecord(deps),
    ...createActivityClear(deps)
  } satisfies Record<ActivityMessageType, MessageHandler>
}
