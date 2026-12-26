import { useScope } from './hooks/use-scope'
import { PageShell } from './page-shell'

export function ShieldReceive() {
  const scope = useScope()
  return <PageShell scope={scope} />
}
