import type { MessageHandler, MessageHandlers } from '@/background/message-dispatch'
import { createBackup } from '@/background/credentials/handlers/backup'
import { createPassword } from '@/background/credentials/handlers/password'
import { createPrivateKey } from '@/background/credentials/handlers/private-key'
import { createReveal } from '@/background/credentials/handlers/reveal'
import { createSoftware } from '@/background/credentials/handlers/software'
import type { CredentialMessageHandlerDeps } from '@/background/credentials/handlers/support'
import type { CredentialMessageType } from '@/background/credentials/message-types'

export type { CredentialMessageHandlerDeps } from '@/background/credentials/handlers/support'

export function createCredentialMessageHandlers(
  deps: CredentialMessageHandlerDeps
): MessageHandlers {
  return {
    ...createPassword(deps),
    ...createSoftware(deps),
    ...createPrivateKey(deps),
    ...createReveal(deps),
    ...createBackup(deps)
  } satisfies Record<CredentialMessageType, MessageHandler>
}
