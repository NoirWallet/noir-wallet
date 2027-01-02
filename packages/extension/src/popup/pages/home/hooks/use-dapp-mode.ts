import { useEffect, useRef, useState } from 'react'
import { useTranslation } from '@/i18n'
import { toast } from '@/store/toast-store'
import type { DAppExecutionMode } from '@/core/dapp/dapp-execution-mode'
import { useDAppConnection } from '../../../hooks/useDAppConnection'
import { useDAppExecutionMode } from '../../../hooks/useDAppExecutionMode'
import { useDialog } from '../../../hooks/useDialog'
import type { useAccountSwitch } from '../../../hooks/useAccountSwitch'
import { useNavigate } from '../../../provider/Router'
import {
  getIncognito,
  getNetworkExecutionCapabilities
} from '@/services/account/account-networks-client'
import { DAppExecutionModeClientError } from '@/services/dapp/dapp-execution-mode-client'
import { presentError } from '@/lib/errors'
import type { useScope } from './use-scope'

export function useDappMode({
  scope,
  switchingTo
}: {
  readonly scope: ReturnType<typeof useScope>
  readonly switchingTo: ReturnType<typeof useAccountSwitch>['switchingTo']
}) {
  const { t } = useTranslation()
  const { confirm } = useDialog()
  const navigate = useNavigate()
  const {
    currentDApp,
    connectedDApps,
    currentAccountAuthorized,
    canConnectCurrentAccount,
    disconnectDApp,
    connectCurrentAccount
  } = useDAppConnection()
  const {
    storageV2Account,
    currentNetwork,
    effectiveWalletId,
    effectiveAccountId,
    accountContextChanging,
    modeScopeKey
  } = scope

  const incognito = getIncognito(storageV2Account, currentNetwork)
  const supportsDAppExecutionMode = incognito.networks.some(
    entry =>
      getNetworkExecutionCapabilities(storageV2Account, entry.chain.id, 'private', currentNetwork)
        .dapp
  )
  const dappExecutionMode = useDAppExecutionMode(
    Boolean(!switchingTo && supportsDAppExecutionMode && effectiveWalletId && effectiveAccountId),
    effectiveWalletId,
    effectiveAccountId,
    currentNetwork
  )
  const connectedDApp = currentDApp && !('disconnectedBySite' in currentDApp) ? currentDApp : null
  const currentDAppUsesEvm = Boolean(
    connectedDApp?.evmAuthorization ||
    connectedDApp?.chainAuthorizations?.some(grant => grant.chainId.startsWith('eip155:'))
  )
  const currentDAppUsesNear = Boolean(
    connectedDApp?.chainAuthorizations?.some(
      grant => grant.chainId === 'near' || grant.chainId.startsWith('near:')
    )
  )
  const currentDAppUsesExecutionMode = currentDAppUsesEvm || currentDAppUsesNear
  const [pendingModeChange, setPendingModeChange] = useState<{
    scopeKey: string
    mode: DAppExecutionMode | null
  } | null>(null)
  const requestedMode = useRef<DAppExecutionMode | null>(null)
  const modeChangeRunning = useRef(false)
  const modeChangeRunId = useRef(0)
  const activeModeChange = pendingModeChange?.scopeKey === modeScopeKey ? pendingModeChange : null
  const modeSwitchPending = activeModeChange !== null
  const latestModeScopeKey = useRef(modeScopeKey)
  latestModeScopeKey.current = modeScopeKey
  useEffect(() => {
    modeChangeRunId.current += 1
    modeChangeRunning.current = false
    requestedMode.current = null
    setPendingModeChange(null)
    return () => {
      modeChangeRunId.current += 1
    }
  }, [modeScopeKey])

  const modeActionsReady =
    !accountContextChanging && (!supportsDAppExecutionMode || dappExecutionMode.ready)
  const modeSelectionDisabled = accountContextChanging || (!modeActionsReady && !modeSwitchPending)
  const privateDAppMode = supportsDAppExecutionMode && dappExecutionMode.state?.mode === 'private'

  const handleDAppClick = async () => {
    if (!modeActionsReady || modeSwitchPending) return
    navigate.navigate(`/dapp-connections?mode=${privateDAppMode ? 'private' : 'public'}`)
  }

  const handleDAppExecutionModeChange = (mode: DAppExecutionMode) => {
    if (modeSelectionDisabled) return
    const current = dappExecutionMode.state
    if (!current) return
    if (mode === 'private' && !current.privateAvailable) {
      toast.error(t('portfolio.incognitoUnavailable'))
      return
    }
    requestedMode.current = mode
    if (modeChangeRunning.current) {
      setPendingModeChange({ scopeKey: modeScopeKey, mode })
      return
    }
    if (current.mode === mode) return
    modeChangeRunning.current = true
    const runId = ++modeChangeRunId.current
    setPendingModeChange({
      scopeKey: modeScopeKey,
      mode: mode === 'private' && !current.privateSetupCompleted ? null : mode
    })
    void (async () => {
      let committed = current
      while (requestedMode.current && requestedMode.current !== committed.mode) {
        const target = requestedMode.current
        const confirmPrivateSetup = target === 'private' && !committed.privateSetupCompleted
        if (confirmPrivateSetup) {
          const accepted = await confirm({
            title: t('portfolio.enableIncognitoAddress'),
            message: t('portfolio.connectedSitesAddress'),
            confirmText: t('common.enable')
          })
          if (runId !== modeChangeRunId.current || latestModeScopeKey.current !== modeScopeKey)
            return
          if (!accepted) break
          if (requestedMode.current !== target) continue
          setPendingModeChange({ scopeKey: modeScopeKey, mode: target })
        }
        let next
        let confirmAffectedOperations = false
        while (true) {
          try {
            next = await dappExecutionMode.setMode(target, {
              confirmPrivateSetup,
              confirmAffectedOperations
            })
            break
          } catch (error) {
            if (runId !== modeChangeRunId.current || latestModeScopeKey.current !== modeScopeKey)
              return
            if (requestedMode.current !== target) break
            if (
              !(error instanceof DAppExecutionModeClientError) ||
              error.code !== 'affected-operations-confirmation-required' ||
              confirmAffectedOperations ||
              !error.impact
            )
              throw error
            const count = error.impact.pendingApprovalCount
            const accepted = await confirm({
              title: t('portfolio.changeDappAddress'),
              message: t(count === 1 ? 'portfolio.cancelOneRequest' : 'portfolio.cancelRequests', {
                count
              }),
              confirmText: t('portfolio.changeAddress')
            })
            if (runId !== modeChangeRunId.current || latestModeScopeKey.current !== modeScopeKey)
              return
            if (!accepted || requestedMode.current !== target) break
            confirmAffectedOperations = true
          }
        }
        if (!next) {
          if (requestedMode.current !== target) continue
          break
        }
        if (runId !== modeChangeRunId.current || latestModeScopeKey.current !== modeScopeKey) return
        if (next.mode === committed.mode) {
          if (requestedMode.current === committed.mode) break
          throw new Error(t('portfolio.modeFailed'))
        }
        committed = next
      }
    })()
      .catch(error => {
        if (runId === modeChangeRunId.current && latestModeScopeKey.current === modeScopeKey) {
          toast.error(presentError(error, t, t('portfolio.modeFailed')))
        }
      })
      .finally(() => {
        if (runId === modeChangeRunId.current && latestModeScopeKey.current === modeScopeKey) {
          requestedMode.current = null
          modeChangeRunning.current = false
          setPendingModeChange(null)
        }
      })
  }

  const dappModeControl = supportsDAppExecutionMode
    ? {
        busy: !modeActionsReady || dappExecutionMode.updating || modeSwitchPending,
        incognitoAvailable: dappExecutionMode.state?.privateAvailable === true,
        onChange: handleDAppExecutionModeChange
      }
    : undefined

  return {
    connectedDApps,
    currentAccountAuthorized,
    canConnectCurrentAccount,
    disconnectDApp,
    connectCurrentAccount,
    supportsDAppExecutionMode,
    dappExecutionMode,
    connectedDApp,
    currentDAppUsesExecutionMode,
    modeSwitchPending,
    modeActionsReady,
    handleDAppClick,
    dappModeControl
  }
}
