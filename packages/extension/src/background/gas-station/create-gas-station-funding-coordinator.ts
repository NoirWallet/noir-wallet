import { IndexedDbTransactionRepository } from '@/infrastructure/persistence/repositories'
import { launchMultichainHardwareSignTab } from '@/lib/hardware-tab'
import type { Network } from '@/types'
import { readActiveWalletScope } from '../account/active-scope'
import { backgroundState } from '../bootstrap/runtime-state'
import { backgroundServices } from '../bootstrap/services'
import { credentialSession } from '../wallet/credential-session'
import { scopedGasStationApiFor } from './gas-station'
import {
  GAS_STATION_FUNDING_ALARM,
  GasStationFundingCoordinator
} from './gas-station-funding-coordinator'
import { signGasStationGasRequest } from './gas-station-signer'

export function createGasStationFundingCoordinator(network: Network): GasStationFundingCoordinator {
  const gasStationFundingRepository = new IndexedDbTransactionRepository()
  return new GasStationFundingCoordinator({
    network,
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
    apiFor: scopedGasStationApiFor,
    signGasRequest: request => signGasStationGasRequest({ network, ...request }),
    continuation: {
      now: Date.now,
      isUnlocked: () =>
        backgroundState.walletLockCleanupPending
          ? Promise.resolve(false)
          : credentialSession.hasUnlockSession(),
      readActiveScope: readActiveWalletScope,
      router: () => backgroundState.evmTransferRouter,
      near: () => backgroundState.nearTransferController,
      rhea: backgroundServices.rheaSwapService,
      rheaActions: () => backgroundState.swapActions,
      combined: backgroundServices.combinedEvmSwap,
      confidential: () => backgroundState.confidentialFundingCoordinator,
      openHardwareSignTab: async transactionId => {
        const request =
          await backgroundState.evmTransferRouter?.getExternalSigningRequest(transactionId)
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
