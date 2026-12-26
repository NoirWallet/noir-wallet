import { Unavailable } from './components/unavailable'
import { useScope } from './hooks/use-scope'
import { PageShell } from './page-shell'

export function ManageAccountNetworks() {
  const scope = useScope()
  if (scope.kind !== 'ready') return <Unavailable />
  return <PageShell scope={scope} />
}
