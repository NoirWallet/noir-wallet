import { useCallback, useEffect, useRef, useState } from 'react'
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
import type { ReadyNetworksScope } from './use-scope'
import type { useSelection } from './use-selection'
import { chainIdsForFamilies, isManageableSoftwareWallet, sameFamilies } from '../utils/families'

export function useSave(
  scope: ReadyNetworksScope,
  selection: ReturnType<typeof useSelection>,
  refreshAddresses: () => void
) {
  const { t } = useTranslation()
  const { goBack, navigate } = useNavigate()
  const [saving, setSaving] = useState(false)
  const attempts = useRef(new LatestAttempt())
  const savingRef = useRef(false)
  const {
    walletId,
    accountId,
    wallet,
    initial,
    chains,
    guideMode,
    currentWalletId,
    currentAccountId
  } = scope
  const {
    selected,
    history,
    date,
    height,
    choosingZcashHistory,
    recoveryFloor,
    changed,
    setError
  } = selection

  const resetSave = useCallback(() => {
    attempts.current.invalidate()
    savingRef.current = false
    setSaving(false)
  }, [])

  useEffect(() => {
    const pending = attempts.current
    return () => pending.invalidate()
  }, [])

  useEffect(() => {
    resetSave()
  }, [walletId, accountId, scope.currentNetwork, scope.addFamily, resetSave])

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
      const softwareMnemonic = isManageableSoftwareWallet(wallet)
      if (familyPlan.action === 'choose-near' && softwareMnemonic && walletId && accountId) {
        const keeping = familyPlan.families
        if (keeping.length > 0 && !sameFamilies(keeping, initial)) {
          await setAccountNetworkSelection({
            walletId,
            accountId,
            families: keeping,
            chainIds: chainIdsForFamilies(chains, keeping),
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
        chainIds: chainIdsForFamilies(chains, selected),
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
    saving,
    save,
    leave
  }
}
