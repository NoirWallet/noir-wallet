import {
  routeConfidentialFundingMessage,
  routeShieldServiceMessage
} from '@/services/shield/background'
import { SHIELD_MESSAGE_TYPES } from '@/services/shield/messages'
import type { MessageHandler, MessageHandlers } from '../message-dispatch'

export function createShieldMessageHandlers(
  deps: Parameters<typeof routeShieldServiceMessage>[3]
): MessageHandlers {
  const shield: MessageHandler = (message, sender, respond) =>
    routeShieldServiceMessage(message, sender, respond, deps)
  const nativeZecSwap: MessageHandler = (message, sender, respond) =>
    routeConfidentialFundingMessage(message, sender, respond, deps)
  return {
    ...Object.fromEntries(SHIELD_MESSAGE_TYPES.map(type => [type, shield])),
    PREPARE_NATIVE_ZEC_INTENTS_SWAP: nativeZecSwap,
    GET_NATIVE_ZEC_INTENTS_SWAP: nativeZecSwap,
    GET_NATIVE_ZEC_INTENTS_SWAP_STATUS: nativeZecSwap,
    CANCEL_NATIVE_ZEC_INTENTS_SWAP: nativeZecSwap
  }
}
