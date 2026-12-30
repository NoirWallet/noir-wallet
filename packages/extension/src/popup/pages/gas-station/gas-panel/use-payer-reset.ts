import { useLayoutEffect } from 'react'
import { forgetNetworkFeePayer } from '@/services/gas-station/network-fee-session'

/**
 * Ends a payer choice with the review it was made in, including closes that bypass `dismiss`.
 * A layout effect runs before the fee row picks its default payer.
 */
export function useNetworkFeePayerReset(onStateChange: object, reviewing: boolean): void {
  useLayoutEffect(() => {
    if (!reviewing) forgetNetworkFeePayer(onStateChange)
  }, [onStateChange, reviewing])
}
