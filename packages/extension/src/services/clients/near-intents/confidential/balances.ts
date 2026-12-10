import { ONE_CLICK_DIRECT_API_BASE } from '../constants'
import { isRecord, optionalString, requestJson } from './api'
import type { ConfidentialBalance } from './types'

export async function getBalances(accessToken: string): Promise<readonly ConfidentialBalance[]> {
  const value = await requestJson(`${ONE_CLICK_DIRECT_API_BASE}/account/balances`, {}, accessToken)
  if (!isRecord(value) || !Array.isArray(value.balances)) {
    throw new Error('Confidential balances response is invalid')
  }
  return Object.freeze(
    value.balances.map(item => {
      if (!isRecord(item)) throw new Error('Confidential balance row is invalid')
      const tokenId = optionalString(item, 'tokenId')
      const available = optionalString(item, 'available')
      if (!tokenId || !available || !/^\d+$/.test(available)) {
        throw new Error('Confidential balance row is invalid')
      }
      return Object.freeze({ tokenId, available, source: optionalString(item, 'source') ?? '' })
    })
  )
}
