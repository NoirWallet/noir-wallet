import { credentialSession } from '../wallet/session/credential-session'
import { SecureStorage } from '../../core/wallet/secure-storage'
import {
  getAppliedSidePanelMode,
  applyExtensionDisplayMode,
  persistSidePanelMode,
  enqueueExtensionDisplayModeUpdate
} from './extension-display-mode'
import type { MessageHandlers } from '../message-dispatch'

export function createDisplayModeHandlers() {
  return {
    'platform/display-mode|set|'(message, _sender, sendResponse) {
      if (typeof message.sidePanelMode !== 'boolean') {
        sendResponse({ success: false, error: 'Invalid extension display mode' })
        return true
      }

      const updateDisplayMode = async () => {
        // Chrome can destroy the side-panel page as soon as it is disabled, so
        // renew activity in Background instead of relying on the page's event handler.
        const lastUserActivityAt = Date.now()
        await credentialSession.touch(lastUserActivityAt)
        await chrome.storage.local.set({
          [SecureStorage.LAST_ACTIVITY_KEY]: lastUserActivityAt
        })

        const previousMode = getAppliedSidePanelMode()
        if (message.sidePanelMode) {
          await applyExtensionDisplayMode(true)
          try {
            await persistSidePanelMode(true)
          } catch (error) {
            await applyExtensionDisplayMode(previousMode).catch(() => {})
            throw error
          }
          return
        }

        // Disabling the panel can destroy the sender page immediately. Persist
        // first so the next toolbar click reliably restores popup mode.
        await persistSidePanelMode(false)
        try {
          await applyExtensionDisplayMode(false)
        } catch (error) {
          await Promise.allSettled([
            persistSidePanelMode(previousMode),
            applyExtensionDisplayMode(previousMode)
          ])
          throw error
        }
      }

      enqueueExtensionDisplayModeUpdate(updateDisplayMode)
        .then(() => sendResponse({ success: true, sidePanelMode: getAppliedSidePanelMode() }))
        .catch(error => {
          sendResponse({
            success: false,
            error:
              error instanceof Error ? error.message : 'Failed to change extension display mode'
          })
        })
      return true
    },
    'platform/display-mode|get|'(_message, _sender, sendResponse) {
      enqueueExtensionDisplayModeUpdate(async () => getAppliedSidePanelMode())
        .then(sidePanelMode => sendResponse({ success: true, sidePanelMode }))
        .catch(error => {
          sendResponse({
            success: false,
            error: error instanceof Error ? error.message : 'Failed to read extension display mode'
          })
        })
      return true
    }
  } satisfies MessageHandlers
}
