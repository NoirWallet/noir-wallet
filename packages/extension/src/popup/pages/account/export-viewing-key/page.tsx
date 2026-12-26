import { Unavailable } from './components/unavailable'
import { useExport } from './hooks/use-export'
import { useScope } from './hooks/use-scope'
import { PageShell } from './page-shell'
import type { ReadyExportViewingKeyScope } from './utils/scope'

export function ExportViewingKey() {
  const scope = useScope()
  if (scope.kind !== 'ready') return <Unavailable />
  return <ReadyExportViewingKey key={scope.remountKey} scope={scope} />
}

function ReadyExportViewingKey({ scope }: { readonly scope: ReadyExportViewingKeyScope }) {
  const exportState = useExport(scope)
  return <PageShell scope={scope} exportState={exportState} />
}
