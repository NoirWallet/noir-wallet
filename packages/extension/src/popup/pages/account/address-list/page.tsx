import type { ActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import { MissingAccount } from './components/missing-account'
import { useActions } from './hooks/use-actions'
import { useCatalog } from './hooks/use-catalog'
import { useIncognito } from './hooks/use-incognito'
import { useScope } from './hooks/use-scope'
import { PageShell } from './page-shell'
import type { ReadyAddressListScope } from './utils/scope'

export function AddressesList({
  receive = false,
  receiveAccount
}: {
  readonly receive?: boolean
  readonly receiveAccount?: ActiveAccountIdentity
}) {
  const scope = useScope(receive, receiveAccount)
  if (scope.kind !== 'ready') return <MissingAccount />
  return <ReadyAddressList key={scope.remountKey} scope={scope} />
}

function ReadyAddressList({ scope }: { readonly scope: ReadyAddressListScope }) {
  const actions = useActions(scope)
  const catalog = useCatalog(scope, actions.resetActions)
  const view = useIncognito(scope, catalog, actions.hidePrivateAddresses)
  return <PageShell scope={scope} catalog={catalog} view={view} actions={actions} />
}
