import { createBitcoinWalletRuntimeError } from '@/core/chains/bitcoin'
import { logger } from '@/lib/logger'
import { notifyBalanceChanged } from '@/store/balance/updates'
import { accountContextTransition } from '../../account/account-context-transition'
import { bitcoinFeatureRuntimePolicy } from '../../bootstrap/feature-flags'
import { backgroundState } from '../../bootstrap/runtime-state'
import { getBitcoinAddressBalancesCoordinator } from '../../chains/bitcoin/bitcoin-address-balances'
import { mapBitcoinWalletRuntimeError } from '../../chains/bitcoin/bitcoin-wallet-runtime-error'
import { bitcoinState } from '../../chains/bitcoin/runtime-state'
import type { RuntimeHandlerMap } from '../types'

export const bitcoinAccountHandlers: RuntimeHandlerMap = {
  GET_BITCOIN_WALLET_IDENTITY: (_message, _sender, sendResponse) => {
    if (!bitcoinFeatureRuntimePolicy.newOperationsEnabled) {
      sendResponse({ error: createBitcoinWalletRuntimeError('unavailable') })
      return true
    }
    void bitcoinState.dapp
      .getActiveWalletIdentity()
      .then(result => sendResponse({ result }))
      .catch(error => sendResponse({ error: mapBitcoinWalletRuntimeError(error) }))
    return true
  },
  GET_BITCOIN_ADDRESS_BALANCES: (_message, _sender, sendResponse) => {
    if (!bitcoinFeatureRuntimePolicy.newOperationsEnabled) {
      sendResponse({ error: createBitcoinWalletRuntimeError('unavailable') })
      return true
    }
    void getBitcoinAddressBalancesCoordinator()
      .readActive()
      .then(result => sendResponse({ result }))
      .catch(error => {
        logger.warn(
          `Bitcoin address balances unavailable: ${error instanceof Error ? error.name : 'UnknownError'}`
        )
        sendResponse({ error: 'Bitcoin address balances unavailable' })
      })
    return true
  },
  SET_ACTIVE_BITCOIN_ADDRESS_TYPE: (message, _sender, sendResponse) => {
    if (!bitcoinFeatureRuntimePolicy.newOperationsEnabled) {
      sendResponse({ error: createBitcoinWalletRuntimeError('unavailable') })
      return true
    }
    void accountContextTransition
      .runActiveOperation(async () => {
        const result = await getBitcoinAddressBalancesCoordinator().setActive({
          walletId: message.walletId,
          accountId: message.accountId,
          addressType: message.addressType
        })
        await bitcoinState.dapp.notifyAccountsChanged()
        await backgroundState.multichainSessionDAppHandler?.notifyAllSessionsChanged()
        await notifyBalanceChanged(
          { keyDomainId: message.walletId, accountId: message.accountId },
          'bitcoin'
        )
        return result
      })
      .then(result => sendResponse({ result }))
      .catch(error => {
        console.warn(
          '[Background] Bitcoin account selection failed:',
          error instanceof Error ? error.name : 'UnknownError'
        )
        sendResponse({ error: 'Bitcoin account selection failed' })
      })
    return true
  }
}
