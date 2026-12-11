import type { MessageHandler, MessageHandlers } from '@/background/message-dispatch'
import { createShieldAccount } from '@/background/shield/handlers/account'
import { createShieldFunding } from '@/background/shield/handlers/funding'
import { createNativeZecIntents } from '@/background/shield/handlers/native-zec'
import type { ShieldMessageHandlerDeps } from '@/background/shield/handlers/support'
import type {
  NativeZecIntentsMessageType,
  ShieldMessageType
} from '@/background/shield/message-types'

export type { ShieldMessageHandlerDeps } from '@/background/shield/handlers/support'

export function createShieldMessageHandlers(deps: ShieldMessageHandlerDeps): MessageHandlers {
  return {
    ...createShieldAccount(deps),
    ...createShieldFunding(deps),
    ...createNativeZecIntents(deps)
  } satisfies Record<ShieldMessageType | NativeZecIntentsMessageType, MessageHandler>
}
