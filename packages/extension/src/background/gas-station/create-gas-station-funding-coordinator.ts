import { nearState } from '../chains/near/runtime-state'
import { evmState } from '../chains/evm/runtime-state'
import { IndexedDbTransactionRepository } from '@/infrastructure/persistence/repositories'
import { launchMultichainHardwareSignTab } from '@/lib/hardware-tab'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { readActiveWalletScope } from '../account/active-scope'
import { backgroundState } from '../bootstrap/runtime-state'
import { backgroundServices } from '../bootstrap/services'
import { credentialSession } from '../wallet/credential-session'
import { scopedGasStationApi } from './gas-station'
import {
  GAS_STATION_FUNDING_ALARM,
  GasStationFundingCoordinator
} from './gas-station-funding-coordinator'
import { signGasStationGasRequest } from './gas-station-signer'

export function createGasStationFundingCoordinator(): GasStationFundingCoordinator {
  const gasStationFundingRepository = new IndexedDbTransactionRepository()
  return new GasStationFundingCoordinator({
    network: DEFAULT_NETWORK,
    repository: gasStationFundingRepository,
    readActiveScope: readActiveWalletScope,
    readUnlockEpoch: async keyDomainId =>
      (await credentialSession.getCredentialBinding(keyDomainId)).globalUnlockEpoch,
    isUnlocked: () =>
      backgroundState.walletLockCleanupPending
        ? Promise.resolve(false)
        : credentialSession.hasUnlockSession(),
    isUnavailable: () =>
      backgroundState.networkRestartRequired || backgroundState.walletLockCleanupPending,
    apiFor: scopedGasStationApi,
    signGasRequest: request => signGasStationGasRequest({ network: DEFAULT_NETWORK, ...request }),
    continuation: {
      now: Date.now,
      isUnlocked: () =>
        backgroundState.walletLockCleanupPending
          ? Promise.resolve(false)
          : credentialSession.hasUnlockSession(),
      readActiveScope: readActiveWalletScope,
      router: () => evmState.router,
      near: () => nearState.controller,
      rhea: backgroundServices.rheaSwapSessions,
      rheaActions: () => backgroundState.swapActions,
      combined: backgroundServices.combinedEvmSwap,
      confidential: () => backgroundState.confidentialFundingCoordinator,
      openHardwareSignTab: async transactionId => {
        const request = await evmState.router?.getExternalSigningRequest(transactionId)
        await launchMultichainHardwareSignTab(transactionId, 'evm', request?.vendor)
      }
    },
    scheduleAlarm: async () => {
      if (!(await chrome.alarms.get(GAS_STATION_FUNDING_ALARM))) {
        await chrome.alarms.create(GAS_STATION_FUNDING_ALARM, { delayInMinutes: 0.5 })
      }
    }
  })
}
