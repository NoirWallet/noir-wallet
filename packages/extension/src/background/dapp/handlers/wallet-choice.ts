import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { MessageHandler } from '@/background/message-dispatch'
import { handleEvmWalletChoiceMessage } from '@/background/dapp/shared/evm-wallet-choice'

const handle: MessageHandler = (message, sender, sendResponse) =>
  handleEvmWalletChoiceMessage(message, sender, sendResponse)

export function createWalletChoice(): Record<string, MessageHandler> {
  return {
    'dapp/wallet-choice|preference|evm': handle,
    'dapp/wallet-choice|request|evm': handle,
    'dapp/wallet-choice|get|evm': handle,
    'dapp/wallet-choice|resolve|evm': handle
  }
}

const walletChoiceRoute = (
  action: 'preference' | 'request' | 'get' | 'resolve'
): RuntimeRouteSpec => ({
  type: 'dapp/wallet-choice',
  auth: 'content',
  action,
  chain: 'evm',
  handler: `dapp/wallet-choice|${action}|evm`,
  parsed: false,
  keepPayloadAction: false
})

export const walletChoiceRoutes: readonly RuntimeRouteSpec[] = [
  walletChoiceRoute('preference'),
  walletChoiceRoute('request'),
  walletChoiceRoute('get'),
  walletChoiceRoute('resolve')
]
