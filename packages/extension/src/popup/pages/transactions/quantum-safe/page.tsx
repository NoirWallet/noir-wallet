import { Unavailable } from './components/unavailable'
import { useForm } from './hooks/use-form'
import { useScope } from './hooks/use-scope'
import { useStatus } from './hooks/use-status'
import { PageShell } from './page-shell'
import type {
  MigrationContext,
  MigrationDraft
} from '@/popup/pages/transactions/quantum-safe/utils/quantum-safe-migration'

export function QuantumSafeMigrationPage() {
  const scope = useScope()
  if (scope.kind !== 'ready') return <Unavailable onLeave={scope.leave} />
  return (
    <ReadyMigration
      key={scope.remountKey}
      context={scope.context}
      unshieldDraft={scope.unshieldDraft}
      onBack={scope.leave}
    />
  )
}

function ReadyMigration({
  context,
  unshieldDraft,
  onBack
}: {
  readonly context: MigrationContext
  readonly unshieldDraft?: MigrationDraft
  readonly onBack: () => void
}) {
  const form = useForm(context, unshieldDraft)
  const status = useStatus(form)
  return (
    <PageShell
      context={context}
      unshieldDraft={unshieldDraft}
      form={form}
      status={status}
      onBack={onBack}
    />
  )
}
