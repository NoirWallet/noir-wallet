import { useEffect, useMemo, useRef, useState } from 'react'
import { getFullZcashRecoveryBirthdayHeight } from '@/core/wallet/birthday-height'
import type { AccountNetworkFamily } from '@/core/wallet/account-network-selection'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import dayjs from '@/lib/dayjs'
import type { ReadyNetworksScope } from './use-scope'
import { familiesChanged } from '../utils/families'
import { shouldChooseZcashHistory, type ZcashHistory } from '../utils/zcash-history'

export function useSelection(scope: ReadyNetworksScope) {
  const { walletId, accountId, currentNetwork, account, available, initial, suggested, addFamily } =
    scope
  const [selected, setSelected] = useState<readonly AccountNetworkFamily[]>(suggested)
  const [history, setHistory] = useState<ZcashHistory>('new')
  const [date, setDate] = useState<dayjs.Dayjs | null>(null)
  const [height, setHeight] = useState('')
  const [error, setError] = useState<string | null>(null)
  const initializedScope = useRef<string | null>(null)
  const choosingZcashHistory = shouldChooseZcashHistory(account, selected)
  const recoveryFloor = getFullZcashRecoveryBirthdayHeight(DEFAULT_NETWORK)
  const changed = useMemo(
    () => familiesChanged(available, selected, initial),
    [available, initial, selected]
  )

  useEffect(() => {
    const nextScope = `${currentNetwork}:${walletId}:${accountId}:${addFamily}`
    if (initializedScope.current === nextScope) return
    initializedScope.current = nextScope
    setSelected(suggested)
    setHistory('new')
    setDate(null)
    setHeight('')
    setError(null)
  }, [walletId, accountId, currentNetwork, account, addFamily, suggested])

  const changeSelected = (families: readonly AccountNetworkFamily[]) => {
    setSelected(families)
    setError(null)
  }

  return {
    selected,
    history,
    setHistory,
    date,
    setDate,
    height,
    setHeight,
    error,
    setError,
    choosingZcashHistory,
    recoveryFloor,
    changed,
    changeSelected
  }
}
