import type { MessageHandler, MessageHandlers } from '@/background/message-dispatch'
import { createAddressType } from '@/background/bitcoin/handlers/address-type'
import { createIdentity } from '@/background/bitcoin/handlers/identity'
import { createList } from '@/background/network/handlers/list'
import { createSelection } from '@/background/network/handlers/selection'
import { createTargets } from '@/background/receive/handlers/targets'
import { createCreated } from '@/background/wallet/handlers/created'
import { createRemove as createWalletRemove } from '@/background/wallet/handlers/remove'
import { createRename as createWalletRename } from '@/background/wallet/handlers/rename'
import { createReset } from '@/background/wallet/handlers/reset'
import { createAdd } from './handlers/add'
import { createHide } from './handlers/hide'
import { createInspectZcashHistory } from './handlers/inspect-zcash-history'
import { createPin } from './handlers/pin'
import { createRemove } from './handlers/remove'
import { createRename } from './handlers/rename'
import { createSwitch } from './handlers/switch'
import { createSwitched } from './handlers/switched'
import type { AccountMessageHandlerDeps } from './handlers/support'
import type { AccountMessageType } from './message-types'

export type { AccountMessageHandlerDeps } from './handlers/support'

export function createAccountMessageHandlers(deps: AccountMessageHandlerDeps): MessageHandlers {
  return {
    ...createIdentity(deps),
    ...createAddressType(deps),
    ...createTargets(deps),
    ...createList(deps),
    ...createSelection(deps),
    ...createCreated(deps),
    ...createWalletRename(deps),
    ...createWalletRemove(deps),
    ...createReset(deps),
    ...createInspectZcashHistory(deps),
    ...createAdd(deps),
    ...createSwitch(deps),
    ...createRemove(deps),
    ...createRename(deps),
    ...createPin(deps),
    ...createHide(deps),
    ...createSwitched(deps)
  } satisfies Record<AccountMessageType, MessageHandler>
}
