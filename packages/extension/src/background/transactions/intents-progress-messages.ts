import { normalizeIntentsProgressEntry } from '@/lib/intents-progress'
import { getOwnExtensionSenderContext, isRuntimeRecord } from '@/lib/runtime-message-security'
import type { MessageHandlers } from '../message-dispatch'
import { transactionMonitor } from './transaction-monitor'

export const intentsProgressHandlers = {
  REGISTER_INTENTS_PROGRESS(message, sender, respond) {
    if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page') {
      respond({ success: false, error: 'Unauthorized Intents progress request' })
      return true
    }
    const progress = normalizeIntentsProgressEntry(message.progress)
    if (!progress || !isRuntimeRecord(message.progress)) {
      respond({ success: false, error: 'Invalid Intents progress' })
      return true
    }
    const { walletId, accountId } = message.progress
    void transactionMonitor
      .addTransaction({
        ...progress,
        ...(typeof walletId === 'string' ? { walletId } : {}),
        ...(typeof accountId === 'string' ? { accountId } : {})
      })
      .then(() => respond({ success: true }))
      .catch(error =>
        respond({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to save Intents progress'
        })
      )
    return true
  },
  GET_INTENTS_PROGRESS(message, sender, respond) {
    if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page') {
      respond({ success: false, error: 'Unauthorized Intents progress request' })
      return true
    }
    if (typeof message.accountKey !== 'string' || !message.accountKey) {
      respond({ success: false, error: 'Invalid Intents progress account' })
      return true
    }
    void transactionMonitor
      .getProgress(message.accountKey)
      .then(progress => respond({ success: true, progress }))
      .catch(error =>
        respond({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to load Intents progress'
        })
      )
    return true
  }
} satisfies MessageHandlers
