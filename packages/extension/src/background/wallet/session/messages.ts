import type { MessageHandler, MessageHandlers } from '@/background/message-dispatch'
import { createAutoLock } from '@/background/wallet/handlers/auto-lock'
import { createInitialization } from '@/background/wallet/handlers/initialization'
import { createLock } from '@/background/wallet/handlers/lock'
import { createState } from '@/background/wallet/handlers/state'
import { createUnlock } from '@/background/wallet/handlers/unlock'
import type { SessionMessageHandlerDeps } from './handlers/support'
import type { SessionMessageType } from './message-types'

export type { SessionMessageHandlerDeps } from './handlers/support'

export function createSessionMessageHandlers(deps: SessionMessageHandlerDeps): MessageHandlers {
  return {
    ...createUnlock(deps),
    ...createLock(deps),
    ...createAutoLock(deps),
    ...createState(deps),
    ...createInitialization(deps)
  } satisfies Record<SessionMessageType, MessageHandler>
}
