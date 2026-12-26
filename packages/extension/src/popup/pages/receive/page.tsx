import { AddressesList } from '@/popup/pages/account/address-list/page'
import { ShieldReceive } from '@/popup/pages/shield/receive/page'
import { Pending } from './components/pending'
import { useActivePublicScope, useScope } from './hooks/use-scope'
import { PageShell } from './page-shell'

export function Receive() {
  const kind = useScope()
  if (kind === 'shield') return <ShieldReceive />
  if (kind === 'listed') return <AddressesList receive />
  return <ActivePublicReceive />
}

function ActivePublicReceive() {
  const scope = useActivePublicScope()
  if (scope.kind !== 'ready') return <Pending scope={scope} />
  return <PageShell receiveAccount={scope.receiveAccount} />
}
