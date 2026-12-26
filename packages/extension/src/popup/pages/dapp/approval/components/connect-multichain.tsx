import {
  ConnectionPermissionSummary,
  DAppConnectionHeader
} from '@/popup/components/dapp/ApprovalRequestPresentation'
import { MultichainConnectionAccounts } from '@/popup/components/dapp/MultichainConnectionAccounts'
import type {
  MultichainConnectionAccount,
  MultichainConnectionAccountOption,
  MultichainConnectionScope
} from '@/popup/services/dapp-connection-presentation'
import type { DAppSite } from '@/popup/services/dapp-site'
import { parseMultichainScopes } from '../utils/accounts'

export function ConnectMultichain({
  site,
  scopes,
  selections,
  onToggleAccount,
  onTogglePermission
}: {
  readonly site: DAppSite
  readonly scopes: unknown
  readonly selections: Record<string, string[]>
  readonly onToggleAccount: (account: MultichainConnectionAccount) => void
  readonly onTogglePermission: (
    scope: MultichainConnectionScope,
    account: MultichainConnectionAccountOption
  ) => void
}) {
  return (
    <div className="space-y-5">
      <DAppConnectionHeader {...site} />

      <MultichainConnectionAccounts
        scopes={parseMultichainScopes(scopes)}
        selections={selections}
        onToggleAccount={onToggleAccount}
        onTogglePermission={onTogglePermission}
      />

      <ConnectionPermissionSummary />
    </div>
  )
}
