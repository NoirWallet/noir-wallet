import type { MessageHandlers, MessageHandler } from '../../message-dispatch'
import { handleAnalyticsMessage } from './reporter'

const recordAnalytics: MessageHandler = message => {
  handleAnalyticsMessage(message as Parameters<typeof handleAnalyticsMessage>[0])
  return false
}

export const analyticsHandlers = {
  'platform/analytics|event|': recordAnalytics,
  'platform/analytics|page-view|': recordAnalytics
} satisfies MessageHandlers
