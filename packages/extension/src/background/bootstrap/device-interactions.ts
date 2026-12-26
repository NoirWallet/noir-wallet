import { cancelIncognitoDeviceRequests } from '../hardware/incognito-device'
import { cancelAllKeystoneEvmSigning } from '../hardware/keystone-evm-message-signing'
import { cancelAllLedgerSigning } from '../hardware/ledger-signing-coordinator'

export async function cancelDeviceInteractions(reason: string, includeSetup = true) {
  if (includeSetup) cancelIncognitoDeviceRequests(reason)
  await Promise.all([cancelAllKeystoneEvmSigning(reason), cancelAllLedgerSigning(reason)])
}
