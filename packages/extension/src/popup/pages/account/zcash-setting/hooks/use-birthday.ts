import { useEffect, useState } from 'react'
import { getBirthdayDateFromBlockTimestamp } from '@/lib/zcash-birthday'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import { getCachedBlockTime } from '../utils/birthday'

export function useBirthday(walletId: string, accountId: string, birthdayHeightHint: number) {
  const [birthdayHeight, setBirthdayHeight] = useState<number | null>(null)
  const [birthdayDate, setBirthdayDate] = useState<Date | null>(null)
  const [birthdayLoading, setBirthdayLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    setBirthdayHeight(null)
    setBirthdayDate(null)
    setBirthdayLoading(true)

    const loadBirthday = async () => {
      try {
        let height = birthdayHeightHint || 0
        let source = height > 0 ? 'stored' : 'none'

        if (height <= 0) {
          const resolved = await zcashWalletRuntimeClient.resolveBirthdayHeight(walletId, accountId)
          height = resolved.height
          source = resolved.source
        }

        if (cancelled) return
        setBirthdayHeight(height > 0 ? height : null)

        if (height <= 0 || source === 'fallback') return

        try {
          const timestamp = await getCachedBlockTime(height)
          if (!cancelled) {
            setBirthdayDate(getBirthdayDateFromBlockTimestamp(timestamp)?.toDate() ?? null)
          }
        } catch {
          if (!cancelled) setBirthdayDate(null)
        }
      } catch {
        if (!cancelled) {
          setBirthdayHeight(null)
          setBirthdayDate(null)
        }
      } finally {
        if (!cancelled) setBirthdayLoading(false)
      }
    }

    void loadBirthday()

    return () => {
      cancelled = true
    }
  }, [walletId, accountId, birthdayHeightHint])

  return {
    birthdayHeight,
    birthdayDate,
    birthdayLoading
  }
}
