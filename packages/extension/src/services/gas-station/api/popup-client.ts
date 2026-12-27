import { GasStationApi } from './endpoints'
import { resolvePopupGasStationAccountIdentity } from '../account-scope'

/** Popup pages ask Background for the current wallet session token. */
async function readPopupAccountToken(): Promise<string | null> {
  const identity = await resolvePopupGasStationAccountIdentity()
  if (!identity) return null
  const walletId = identity.walletId
  const response: unknown = await chrome.runtime.sendMessage({
    type: 'GET_NOIR_ACCOUNT_TOKEN',
    walletId
  })
  if (
    !response ||
    typeof response !== 'object' ||
    !('result' in response) ||
    typeof response.result !== 'string' ||
    !/^[0-9a-fA-F]{64}$/.test(response.result)
  ) {
    throw new Error('Gas Station account sign-in unavailable')
  }
  const latest = await resolvePopupGasStationAccountIdentity()
  if (latest?.walletId !== walletId) {
    throw new Error('Wallet changed during Gas Station account sign-in')
  }
  return response.result
}

/** Shared popup client. Origin defaults to NOIR_API_URL; tokenProvider supplies the Bearer token. */
export const gasStationApi = new GasStationApi({
  tokenProvider: readPopupAccountToken
})
