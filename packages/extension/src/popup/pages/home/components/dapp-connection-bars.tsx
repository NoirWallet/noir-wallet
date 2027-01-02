import type { AccountRef } from '@/core/dapp/dapp-manager'
import type { useDappMode } from '../hooks/use-dapp-mode'
import { ConnectedDAppBar } from '../../../components/dapp/ConnectedDAppBar'
import { DAppConnectPrompt } from '../../../components/dapp/DAppConnectPrompt'

export function DappConnectionBars({
  switching,
  dappMode,
  account,
  accountName,
  darkPalette
}: {
  readonly switching: boolean
  readonly dappMode: ReturnType<typeof useDappMode>
  readonly account: AccountRef | null
  readonly accountName: string
  readonly darkPalette: boolean
}) {
  const { connectedDApp, currentDAppUsesExecutionMode } = dappMode
  if (switching || !connectedDApp) return null
  const executionMode = dappMode.supportsDAppExecutionMode
    ? (dappMode.dappExecutionMode.state?.mode ?? null)
    : 'main'
  if (dappMode.currentAccountAuthorized) {
    return (
      <ConnectedDAppBar
        dapp={connectedDApp}
        account={account}
        executionMode={executionMode}
        darkPalette={darkPalette}
        modeControl={dappMode.dappModeControl}
        onManage={dappMode.handleDAppClick}
        onDisconnect={dappMode.disconnectDApp}
      />
    )
  }
  if (!dappMode.canConnectCurrentAccount) return null
  return (
    <DAppConnectPrompt
      host={connectedDApp.host}
      favicon={connectedDApp.favicon}
      accountName={accountName}
      executionMode={currentDAppUsesExecutionMode ? executionMode : 'main'}
      darkPalette={darkPalette}
      modeControl={currentDAppUsesExecutionMode ? dappMode.dappModeControl : undefined}
      onConnect={() => dappMode.connectCurrentAccount(connectedDApp.origin)}
    />
  )
}
