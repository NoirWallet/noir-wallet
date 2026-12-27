import { useEffect, useRef, useState } from 'react'
import { getFullZcashRecoveryBirthdayHeight } from '@/core/wallet/birthday-height'
import type { AccountNetworkFamily } from '@/core/wallet/account-network-selection'
import type dayjs from '@/lib/dayjs'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { useTranslation } from '@/i18n'
import {
  nearAccountChoicePath,
  planAccountNetworkFamilySave
} from '@/core/chains/near/near-choice-entry'
import { LatestAttempt } from '@/lib/async-utils'
import { useNavigate } from '@/popup/provider/Router'
import { setAccountNetworkSelection } from '@/services/account/account-network-selection-client'
import {
  parseZcashHistoryRecoveryHeight,
  resolveZcashHistoryRecoveryDate
} from '@/services/chains/zcash/import-zcash-history-selection'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import { toast } from '@/store/toast-store'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import type { AccountData, Network } from '@/types'
import type { useNetworkOptions } from './use-network-options'
import { shouldChooseZcashHistory, type ZcashHistory } from '../utils/zcash-history'

export function useNetworkSelection(
  options: ReturnType<typeof useNetworkOptions>,
  scope: {
    walletId: string
    account: AccountData
    guideMode: boolean
    currentNetwork: Network
    currentWalletId: string | null
    currentAccountId: string | null
  },
  refreshAddresses: () => void
) {
  const { t } = useTranslation()
  const { goBack, navigate } = useNavigate()
  const [saving, setSaving] = useState(false)
  const attempts = useRef(new LatestAttempt())
  const savingRef = useRef(false)
  const { walletId, account, guideMode, currentWalletId, currentAccountId, currentNetwork } = scope
  const accountId = account.id
  const { available, initial, suggested, addFamily, chains } = options
  const [selected, setSelected] = useState<readonly AccountNetworkFamily[]>(suggested)
  const [history, setHistory] = useState<ZcashHistory>('new')
  const [date, setDate] = useState<dayjs.Dayjs | null>(null)
  const [height, setHeight] = useState('')
  const [error, setError] = useState<string | null>(null)
  const initializedScope = useRef<string | null>(null)
  const scopeKey = `${currentNetwork}:${walletId}:${accountId}:${addFamily}`
  const choosingZcashHistory = shouldChooseZcashHistory(account, selected)
  const recoveryFloor = getFullZcashRecoveryBirthdayHeight(DEFAULT_NETWORK)
  const changed = available.some(family => selected.includes(family) !== initial.includes(family))

  useEffect(() => {
    const pending = attempts.current
    return () => pending.invalidate()
  }, [])

  useEffect(() => {
    if (initializedScope.current === scopeKey) return
    initializedScope.current = scopeKey
    setSelected(suggested)
    setHistory('new')
    setDate(null)
    setHeight('')
    setError(null)
  }, [scopeKey, suggested])

  useEffect(() => {
    attempts.current.invalidate()
    savingRef.current = false
    setSaving(false)
  }, [walletId, accountId, currentNetwork, addFamily])

  const chainIdsFor = (families: readonly AccountNetworkFamily[]) =>
    chains.filter(chain => families.includes(chain.family)).map(chain => chain.id)

  const save = async () => {
    if (savingRef.current) return
    if (selected.length === 0 || !changed) return
    savingRef.current = true
    const attempt = attempts.current.begin()
    const startingWalletId = currentWalletId
    const startingAccountId = currentAccountId
    setSaving(true)
    setError(null)
    try {
      let birthdayHeight: number | undefined
      if (choosingZcashHistory && history === 'height') {
        const parsed = parseZcashHistoryRecoveryHeight(height, recoveryFloor)
        if (parsed.error) {
          throw new Error(t('account.enterHeight', { height: recoveryFloor.toLocaleString() }))
        }
        birthdayHeight = parsed.height
      } else if (choosingZcashHistory && history === 'date') {
        if (!date) throw new Error(t('account.selectFirstDate'))
        birthdayHeight = await resolveZcashHistoryRecoveryDate(date, recoveryFloor, timestamp =>
          zcashWalletRuntimeClient.getBlockByTime(timestamp)
        )
      }
      if (!attempts.current.isCurrent(attempt)) return
      const current = useWalletStore.getState()
      if (
        current.currentWalletId !== startingWalletId ||
        current.currentAccountId !== startingAccountId
      ) {
        throw new Error(t('account.accountChanged'))
      }
      if (current.currentWalletId !== walletId || current.currentAccountId !== accountId) {
        await zcashWalletRuntimeClient.switchAccount(walletId, accountId)
        if (!attempts.current.isCurrent(attempt)) return
      }
      const familyPlan = planAccountNetworkFamilySave({ initial, selected })
      if (familyPlan.action === 'choose-near') {
        const keeping = familyPlan.families
        const selectionChanged =
          keeping.length !== initial.length || keeping.some(family => !initial.includes(family))
        if (keeping.length > 0 && selectionChanged) {
          await setAccountNetworkSelection({
            walletId,
            accountId,
            families: keeping,
            chainIds: chainIdsFor(keeping),
            ...(birthdayHeight === undefined ? {} : { birthdayHeight })
          })
          await rehydrateWalletStore()
        }
        if (!attempts.current.isCurrent(attempt)) return
        navigate(
          nearAccountChoicePath({
            kind: 'enable',
            walletId,
            accountId,
            ...(keeping.length === 0 ? { nearOnly: true } : {})
          })
        )
        return
      }
      await setAccountNetworkSelection({
        walletId,
        accountId,
        families: selected,
        chainIds: chainIdsFor(selected),
        ...(birthdayHeight === undefined ? {} : { birthdayHeight })
      })
      await rehydrateWalletStore()
      if (!attempts.current.isCurrent(attempt)) return
      if (guideMode) refreshAddresses()
      toast.success(t('account.networksUpdated'))
      if (!guideMode) goBack()
    } catch (cause) {
      if (attempts.current.isCurrent(attempt))
        setError(cause instanceof Error ? cause.message : t('account.networksFailed'))
    } finally {
      if (attempts.current.isCurrent(attempt)) {
        savingRef.current = false
        setSaving(false)
      }
    }
  }

  const leave = () => (guideMode ? navigate('/', { replace: true }) : goBack())

  return {
    selected,
    changed,
    history,
    setHistory,
    date,
    setDate,
    height,
    setHeight,
    error,
    choosingZcashHistory,
    recoveryFloor,
    changeSelected: (families: readonly AccountNetworkFamily[]) => {
      setSelected(families)
      setError(null)
    },
    saving,
    save,
    leave
  }
}
