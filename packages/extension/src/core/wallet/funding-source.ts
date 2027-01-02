import {
  isZcashHardwareKeySource,
  zcashDeviceOperations
} from '@/core/keyring/domain/hardware-capabilities'
import type { FundingSource, KeySource, ZcashBalance } from '../../types/wallet'
import { getFundingBalance, type FundingBalance } from './funding-balance'

export interface FundingSourceOption extends FundingBalance {
  readonly type: FundingSource
  readonly address: string
  readonly disabledReason?: string
}

export function getFundingSourceUnavailableReason(
  keySource: KeySource | undefined,
  source: FundingSource
): string | undefined {
  return source === 'transparent' &&
    isZcashHardwareKeySource(keySource) &&
    zcashDeviceOperations(keySource).transparent !== true
    ? 'Transparent funding is not supported by this account.'
    : undefined
}

export function getFundingSourceOptions(
  balance: ZcashBalance | null | undefined,
  addresses: Readonly<Partial<Record<FundingSource, string>>>,
  keySource: KeySource | undefined,
  includeBonsai = false
): FundingSourceOption[] {
  const sources: FundingSource[] = ['shielded', 'transparent']
  const account = balance?.bonsaiAccount
  if (includeBonsai && (keySource ?? 'software') === 'software' && account) sources.push('bonsai')
  return sources.map(type => {
    const address = (type === 'bonsai' ? account?.defaultAddress : addresses[type]) ?? ''
    return {
      type,
      address,
      ...getFundingBalance(balance, type),
      disabledReason:
        getFundingSourceUnavailableReason(keySource, type) ??
        (address ? undefined : 'Address is not available yet.')
    }
  })
}
