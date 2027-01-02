import {
  ConnectionPermissionSummary,
  DAppConnectionHeader
} from '@/popup/components/dapp/ApprovalRequestPresentation'
import { MultichainConnectionAccounts } from '@/popup/components/dapp/MultichainConnectionAccounts'
import { toggleMultichainConnectionAccount } from '@/services/dapp/dapp-connection-presentation'
import type { DAppSite } from '@/services/dapp/dapp-site'
import type { ApprovalRequestState } from '../hooks/use-request'
import { parseMultichainScopes, toggleScopeAccount } from '../utils/accounts'

export function ConnectMultichain({
  site,
  scopes,
  selections,
  setSelections
}: {
  readonly site: DAppSite
  readonly scopes: unknown
  readonly selections: Record<string, string[]>
  readonly setSelections: ApprovalRequestState['setSelectedScopes']
}) {
  return (
    <div className="space-y-5">
      <DAppConnectionHeader {...site} />

      <MultichainConnectionAccounts
        scopes={parseMultichainScopes(scopes)}
        selections={selections}
        onToggleAccount={account =>
          setSelections(previous => toggleMultichainConnectionAccount(account, previous))
        }
        onTogglePermission={(scope, account) =>
          setSelections(previous => toggleScopeAccount(scope, account, previous))
        }
      />

      <ConnectionPermissionSummary />
    </div>
  )
}
