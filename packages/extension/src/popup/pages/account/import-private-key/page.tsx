import { useImport } from './hooks/use-import'
import { PageShell } from './page-shell'

export function ImportPrivateKey() {
  const importState = useImport()
  return <PageShell importState={importState} />
}
