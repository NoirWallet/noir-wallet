import {
  readUnlockedMnemonicWordCount,
  startChosenNearAccount,
  writeChosenNearChainAccount
} from '../../chains/near/near-chosen-account'
import { synchronizeCurrentSoftwareWalletNetworkMetadata } from '../../wallet/software-network-metadata'
import { handleAddWalletAccount } from '../../account/account-operations'
import { handleNearNamedAccountMessage } from '../../chains/near/near-account-messages'
import { handleNearImportAccountMessage } from '../../chains/near/near-import-account-page'
import { handleNearAccountChoiceMessage } from '../../chains/near/near-account-choice'
import {
  handleNearAccessKeyMessage,
  isNearAccessKeyRuntimeMessage
} from '../../chains/near/near-access-key-messages'
import { refreshPinnedNearIdentityAfterCreation } from '../../chains/near/near-named-account'
import { useWalletStore } from '@/store/wallet-store'
import type { RuntimeHandler, RuntimeHandlerMap, RuntimeSendResponse } from '../types'

const handleNearAccountChoice: RuntimeHandler = (message, _sender, sendResponse) => {
  void handleNearAccountChoiceMessage(message, {
    readWordCount: readUnlockedMnemonicWordCount,
    createAccount: async input => {
      const created = await handleAddWalletAccount(input.walletId, input.accountName, {
        expectedDerivationIndex: input.derivationIndex,
        ...(input.birthdayHeight === undefined ? {} : { birthdayHeight: input.birthdayHeight }),
        ...(input.selectedNetworkFamilies === undefined
          ? {}
          : { selectedNetworkFamilies: input.selectedNetworkFamilies })
      })
      const account = useWalletStore.getState().getAccount(input.walletId, created.accountId)
      if (!account || account.derivationIndex !== input.derivationIndex) {
        throw new Error('Account derivation index did not match')
      }
      return { accountId: created.accountId, derivationIndex: account.derivationIndex }
    },
    writeChainAccount: writeChosenNearChainAccount,
    startOnChainAccount: startChosenNearAccount,
    sync: synchronizeCurrentSoftwareWalletNetworkMetadata
  })
    .then(result => sendResponse({ result }))
    .catch(() => sendResponse({ error: 'unavailable' }))
  return true
}

const handleNearImportAccount: RuntimeHandler = (message, _sender, sendResponse) => {
  void handleNearImportAccountMessage(message)
    .then(async result => {
      if (result.status === 'committed') await synchronizeCurrentSoftwareWalletNetworkMetadata()
      sendResponse({ result })
    })
    .catch(() => sendResponse({ error: 'unavailable' }))
  return true
}

const handleNearNamedAccount: RuntimeHandler = (message, _sender, sendResponse) => {
  void handleNearNamedAccountMessage(message)
    .then(result =>
      refreshPinnedNearIdentityAfterCreation(
        result,
        synchronizeCurrentSoftwareWalletNetworkMetadata
      )
    )
    .then(result => sendResponse({ result }))
    .catch(() => sendResponse({ error: 'unavailable' }))
  return true
}

export function handleNearAccessKeyRuntimeMessage(
  message: Record<string, unknown>,
  sender: chrome.runtime.MessageSender,
  sendResponse: RuntimeSendResponse
): boolean {
  if (!isNearAccessKeyRuntimeMessage(message)) return false
  void handleNearAccessKeyMessage(message, sender)
    .then(result => sendResponse(result))
    .catch(() => sendResponse({ error: 'internal' }))
  return true
}

export const nearAccountHandlers: RuntimeHandlerMap = {
  NEAR_ACCOUNT_CHOICE_DISCOVER: handleNearAccountChoice,
  NEAR_ACCOUNT_CHOICE_COMMIT: handleNearAccountChoice,
  NEAR_IMPORT_ACCOUNT_DISCOVER: handleNearImportAccount,
  NEAR_IMPORT_ACCOUNT_DISCOVER_PHRASE: handleNearImportAccount,
  NEAR_IMPORT_ACCOUNT_COMMIT: handleNearImportAccount,
  NEAR_NAMED_ACCOUNT_CHECK: handleNearNamedAccount,
  NEAR_NAMED_ACCOUNT_CREATE: handleNearNamedAccount,
  NEAR_NAMED_ACCOUNT_STATUS: handleNearNamedAccount,
  NEAR_NAMED_ACCOUNT_ABANDON: handleNearNamedAccount,
  NEAR_NAMED_ML_DSA_DELETE: handleNearNamedAccount,
  NEAR_IMPLICIT_ACCOUNT_CREATE: handleNearNamedAccount,
  NEAR_CHAIN_OPEN_PHRASE: handleNearNamedAccount,
  NEAR_CHAIN_OPEN_ABORT: handleNearNamedAccount,
  NEAR_CHAIN_OPEN_ACCOUNT: handleNearNamedAccount,
  NEAR_NAMED_ACCOUNT_NAME_AVAILABLE: handleNearNamedAccount
}
