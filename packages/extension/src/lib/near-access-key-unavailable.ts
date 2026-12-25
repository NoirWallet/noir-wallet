import { sendMessages } from '@/i18n/messages/send'

const NEAR_ACCESS_KEY_UNAVAILABLE_MESSAGES = Object.freeze([
  'The active Account has no usable full-access NEAR key',
  'The derived NEAR access key is not registered on the sender account',
  'The derived NEAR access key is not registered',
  'NEAR native transfers require a full-access key',
  'NEAR token transfers require a full-access key',
  'NEAR Intents deposits require a full-access key',
  'NEAR fungible deposits require a full-access key',
  'NEAR transactions require a full-access key',
  'RHEA Swap NEAR execution requires an active full-access key',
  'The active NEAR access key is not registered.',
  ...sendMessages.nearAddFullAccessKey
])

export function isNearAccessKeyUnavailableMessage(message: string | null | undefined): boolean {
  return typeof message === 'string' && NEAR_ACCESS_KEY_UNAVAILABLE_MESSAGES.includes(message)
}
