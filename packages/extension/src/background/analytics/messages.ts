import type { MessageHandlers, MessageHandler } from '../message-dispatch'
import { handleAnalyticsMessage } from './reporter'

const recordAnalytics: MessageHandler = message => {
  handleAnalyticsMessage(message)
  return false
}

export const analyticsHandlers = {
  ANALYTICS_EVENT: recordAnalytics,
  ANALYTICS_PAGE_VIEW: recordAnalytics
} satisfies MessageHandlers
