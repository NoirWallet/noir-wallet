import { SEND_QUEUE_NOTIFICATION_ID } from '../../activity/activity-notifications'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { getEvmNetworkConfig, type EvmNetworkConfig } from '@/config/networks'
import {
  createConfiguredEvmRpcClient,
  loadActiveEvmPortfolioContext
} from '@/infrastructure/chains/evm'
import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'
import { dappManager } from '../dapp-runtime'
import { accountContextTransition } from '../../account/account-context-transition'
import type { BackgroundEvmTransferController } from '../../chains/evm/evm-transfer-controller'
import { credentialSession } from '../../wallet/credential-session'
import { dappHandler } from '../dapp-handler'
import { BackgroundEvmDAppHandler, type EvmDAppTabInfo } from './evm-dapp-handler'
import { Eip1193ProviderError, type ParsedEip1193ChainRequest } from '@/core/dapp/eip1193'
import { readWalletMetadata, setAccountNetworkSelection } from '@/lib/wallet-metadata-storage'
import { rehydrateWalletStore } from '@/store/wallet-store'
import { parseChainId } from '@/core/chains/registry'
import {
  filterEnabledDAppContext,
  isDAppNetworkEnabled,
  listDAppChainAccounts
} from '../dapp-chain-account-catalog'
import { parseEvmAccountBinding } from '@/core/chains/evm/account-binding'
import { PrivateExecutionUnavailableError } from '@/core/dapp/dapp-execution-mode'
import {
  dappExecutionModeCoordinator,
  dappExecutionModeRequestGate,
  dappMessageExecution
} from '../dapp-execution-mode'
import { evmDAppOperationStore } from './evm-dapp-operation-store'
import type { RheaSwapSessionCoordinator } from '../../swap/rhea/rhea-swap-session-coordinator'
import type { RheaOrderExecution } from '../../swap/rhea/rhea-swap-order'
import { EvmDAppPrivateTransferCoordinator } from './evm-dapp-private-transfer'
import { EVM_TRANSACTION_MONITOR_ALARM } from '../../chains/evm/evm-transaction-monitor'
import { NEAR_INTENTS_TRANSACTION_MONITOR_ALARM } from '../../swap/near-intents-transaction-monitor'
import { createDappGasStationEntry } from '../dapp-gas-station-entry'

async function notifySendQueueBlocked(): Promise<void> {
  await chrome.notifications.create(SEND_QUEUE_NOTIFICATION_ID, {
    type: 'basic',
    iconUrl: chrome.runtime.getURL('icons/icon128.png'),
    title: 'Transaction not sent',
    message:
      'Unable to verify the send queue. Check your pending transactions in Activity and try again.'
  })
}

async function notifyTransactionSubmitted(confidential = false): Promise<void> {
  await Promise.all([
    chrome.alarms.create(EVM_TRANSACTION_MONITOR_ALARM, { when: Date.now() + 100 }),
    ...(confidential
      ? [chrome.alarms.create(NEAR_INTENTS_TRANSACTION_MONITOR_ALARM, { when: Date.now() + 100 })]
      : []),
    chrome.runtime.sendMessage({ type: 'TRANSACTION_ADDED' }).catch(() => {})
  ])
}

async function readPrivateTransferSlippageBps(): Promise<number> {
  const stored = (await chrome.storage.local.get('swap_preferences')).swap_preferences
  const state =
    stored && typeof stored === 'object' && !Array.isArray(stored)
      ? (stored as Record<string, unknown>).state
      : null
  const slippage =
    state && typeof state === 'object' && !Array.isArray(state)
      ? (state as Record<string, unknown>).slippage
      : undefined
  return typeof slippage === 'number' && Number.isFinite(slippage)
    ? Math.round(slippage * 100)
    : 100
}

export function createBackgroundEvmDAppHandler(
  transferController: BackgroundEvmTransferController | null,
  network: EvmNetworkConfig = getEvmNetworkConfig(DEFAULT_NETWORK),
  switchNetwork?: (
    requested: ParsedEip1193ChainRequest,
    origin: string,
    action: 'switch' | 'add',
    tabInfo: EvmDAppTabInfo
  ) => Promise<void>,
  rhea?: Readonly<{
    service: RheaSwapSessionCoordinator
    signatureCoordinator: RheaOrderExecution
  }>
): BackgroundEvmDAppHandler {
  const dappGasStationEntry = createDappGasStationEntry({
    networkMode: network.networkMode,
    chainId: network.chainId,
    nativeDecimals: network.nativeCurrency.decimals
  })
  const storageRepository = new IndexedDbStorageV2Repository()
  const privateTransfer =
    transferController && rhea && network.networkMode === 'mainnet'
      ? new EvmDAppPrivateTransferCoordinator({
          network,
          service: rhea.service,
          signatureCoordinator: rhea.signatureCoordinator,
          transferController,
          approval: dappHandler,
          readSlippageBps: readPrivateTransferSlippageBps,
          onExactOutputSubmitted: () => notifyTransactionSubmitted(true)
        })
      : undefined
  return new BackgroundEvmDAppHandler({
    network,
    ...(dappGasStationEntry === undefined ? {} : { gasStation: dappGasStationEntry }),
    manager: dappManager,
    approval: dappHandler,
    loadActiveContext: async () =>
      filterEnabledDAppContext(
        await loadActiveEvmPortfolioContext(storageRepository, network.chainId),
        'evm'
      ),
    readDisabledNetworkAccount: async () => {
      const context = await loadActiveEvmPortfolioContext(storageRepository, network.chainId)
      return context?.keyDomainSource.kind === 'software' ? context : null
    },
    enableAccountNetwork: async ({ walletId, accountId }) => {
      const snapshot = await readWalletMetadata()
      const state = snapshot?.state
      const wallet = state?.wallets.find(item => item.id === walletId)
      const account = wallet?.accounts.find(item => item.id === accountId)
      if (
        state?.currentWalletId !== walletId ||
        state.currentAccountId !== accountId ||
        state.currentNetwork !== network.networkMode ||
        !account ||
        (wallet?.keySource !== undefined && wallet.keySource !== 'software')
      ) {
        throw new Eip1193ProviderError(4100, 'Wallet account changed. Connect again.')
      }
      const families = account.networkSelections?.[network.networkMode]
      if (!families || families.includes('evm')) return
      const chainIds = account.networkChainSelections?.[network.networkMode]
      await setAccountNetworkSelection(
        walletId,
        accountId,
        network.networkMode,
        [...families, 'evm'],
        undefined,
        chainIds ? [...new Set([...chainIds, network.chainId])] : undefined
      )
      await rehydrateWalletStore()
      void chrome.runtime.sendMessage({ type: 'ACCOUNT_CONTEXT_CHANGED' }).catch(() => {})
    },
    listAccounts: () =>
      listDAppChainAccounts({
        repository: storageRepository,
        chainId: network.chainId,
        family: 'evm',
        isNetworkEnabled: isDAppNetworkEnabled,
        resolveAddress: ({ chainAccount }) =>
          parseEvmAccountBinding(
            chainAccount,
            parseChainId(network.chainId).id
          ).address.toLowerCase()
      }),
    getUnlockEpoch: () => credentialSession.getUnlockEpoch(),
    runActiveOperation: operation => accountContextTransition.runActiveOperation(operation),
    transferController,
    onTransactionSubmitted: () => notifyTransactionSubmitted(),
    onSendQueueBlocked: notifySendQueueBlocked,
    ...(privateTransfer === undefined ? {} : { privateTransfer }),
    operationStore: evmDAppOperationStore,
    messageExecution: dappMessageExecution,
    rpc: createConfiguredEvmRpcClient(DEFAULT_NETWORK, network),
    resolveExecutionIdentity: async ({ context, reference, mainAddress }) => {
      const token = dappExecutionModeRequestGate.capture({
        network: DEFAULT_NETWORK,
        keyDomainId: reference.walletId,
        accountId: reference.accountId
      })
      const state = await dappExecutionModeCoordinator.read(token.scope)
      if (state.mode === 'private' && (!state.privateAvailable || !state.privateSetupCompleted)) {
        throw new PrivateExecutionUnavailableError()
      }
      const address =
        state.mode === 'main'
          ? mainAddress
          : await dappMessageExecution.resolveAddress(context, state.mode)
      await dappExecutionModeRequestGate.waitForStable(token)
      return Object.freeze({ mode: state.mode, address, revision: token.revision })
    },
    ...(switchNetwork === undefined ? {} : { switchNetwork })
  })
}
