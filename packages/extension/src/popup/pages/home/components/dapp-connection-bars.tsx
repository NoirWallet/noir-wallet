import type { AccountRef, ConnectedDApp } from '@/core/dapp/dapp-manager'
import type { DAppExecutionMode } from '@/core/dapp/dapp-execution-mode'
import { ConnectedDAppBar } from '../../../components/dapp/ConnectedDAppBar'
import { DAppConnectPrompt } from '../../../components/dapp/DAppConnectPrompt'
import type { DAppAddressModeControl } from '../../../components/dapp/DAppAddressModeSelector'

export function DappConnectionBars({
  switching,
  connectedDApp,
  currentAccountAuthorized,
  canConnectCurrentAccount,
  account,
  accountName,
  supportsDAppExecutionMode,
  executionMode,
  currentDAppUsesExecutionMode,
  darkPalette,
  modeControl,
  onManage,
  onDisconnect,
  onConnect
}: {
  readonly switching: boolean
  readonly connectedDApp: ConnectedDApp | null
  readonly currentAccountAuthorized: boolean
  readonly canConnectCurrentAccount: boolean
  readonly account: AccountRef | null
  readonly accountName: string
  readonly supportsDAppExecutionMode: boolean
  readonly executionMode: DAppExecutionMode | null | undefined
  readonly currentDAppUsesExecutionMode: boolean
  readonly darkPalette: boolean
  readonly modeControl: DAppAddressModeControl | undefined
  readonly onManage: () => void
  readonly onDisconnect: (origin: string) => Promise<void>
  readonly onConnect: (origin: string) => Promise<void>
}) {
  return (
    <>
      {!switching && connectedDApp && currentAccountAuthorized && (
        <ConnectedDAppBar
          dapp={connectedDApp}
          account={account}
          executionMode={supportsDAppExecutionMode ? (executionMode ?? null) : 'main'}
          darkPalette={darkPalette}
          modeControl={modeControl}
          onManage={onManage}
          onDisconnect={onDisconnect}
        />
      )}
      {!switching && connectedDApp && !currentAccountAuthorized && canConnectCurrentAccount && (
        <DAppConnectPrompt
          host={connectedDApp.host}
          favicon={connectedDApp.favicon}
          accountName={accountName}
          executionMode={
            !currentDAppUsesExecutionMode || !supportsDAppExecutionMode
              ? 'main'
              : (executionMode ?? null)
          }
          darkPalette={darkPalette}
          modeControl={currentDAppUsesExecutionMode ? modeControl : undefined}
          onConnect={() => onConnect(connectedDApp.origin)}
        />
      )}
    </>
  )
}
