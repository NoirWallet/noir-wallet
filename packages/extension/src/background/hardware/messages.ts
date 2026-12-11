import type { MessageHandler, MessageHandlers } from '@/background/message-dispatch'
import { createLedgerConnect } from '@/background/hardware/handlers/ledger-connect'
import { createLedgerSign } from '@/background/hardware/handlers/ledger-sign'
import { createPczt } from '@/background/hardware/handlers/pczt'
import { createProvisioning } from '@/background/hardware/handlers/provisioning'
import type {
  HardwareProvisioningMessageHandlerDeps,
  LedgerSigningMessageHandlerDeps
} from '@/background/hardware/handlers/support'
import { createVendor } from '@/background/hardware/handlers/vendor'
import type {
  HardwareProvisioningMessageType,
  LedgerSigningMessageType,
  PcztSigningMessageType
} from '@/background/hardware/message-types'
import type { HardwarePcztDependencies } from '@/background/hardware/pczt-flow'

export type {
  HardwareProvisioningMessageHandlerDeps,
  LedgerSigningMessageHandlerDeps
} from '@/background/hardware/handlers/support'
export type { HardwarePcztDependencies } from '@/background/hardware/pczt-flow'

export function createHardwareProvisioningMessageHandlers(
  deps: HardwareProvisioningMessageHandlerDeps
): MessageHandlers {
  return {
    ...createProvisioning(deps)
  } satisfies Record<HardwareProvisioningMessageType, MessageHandler>
}

export function createLedgerSigningMessageHandlers(
  deps: LedgerSigningMessageHandlerDeps
): MessageHandlers {
  return {
    ...createLedgerSign(deps),
    ...createLedgerConnect(deps),
    ...createVendor(deps)
  } satisfies Record<LedgerSigningMessageType, MessageHandler>
}

export function createPcztSigningMessageHandlers(deps: HardwarePcztDependencies): MessageHandlers {
  return {
    ...createPczt(deps)
  } satisfies Record<PcztSigningMessageType, MessageHandler>
}
