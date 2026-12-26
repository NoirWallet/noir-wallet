import { isOwnExtensionRouteSender } from '@/lib/runtime-message-security'
import { isActiveSidePanelApprovalSender } from '../surface/extension-prompt-surface'
import { senderIsRegisteredSigningHost } from '../hardware/signing-host'

export function acceptsLedgerApprovalSender(sender: chrome.runtime.MessageSender): boolean {
  return (
    isOwnExtensionRouteSender(sender, chrome.runtime.id, '/approval') ||
    isActiveSidePanelApprovalSender(sender)
  )
}

export function acceptsLedgerSigningSender(sender: chrome.runtime.MessageSender): boolean {
  return (
    isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/ledger-sign') ||
    acceptsLedgerApprovalSender(sender) ||
    senderIsRegisteredSigningHost(sender)
  )
}

export function acceptsLedgerIncognitoSender(sender: chrome.runtime.MessageSender): boolean {
  return (
    senderIsRegisteredSigningHost(sender) ||
    isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/ledger-incognito')
  )
}

export function acceptsHardwarePcztSender(sender: chrome.runtime.MessageSender): boolean {
  return (
    isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/sign') ||
    senderIsRegisteredSigningHost(sender)
  )
}
