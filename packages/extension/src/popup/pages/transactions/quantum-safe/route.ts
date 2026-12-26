import {
  readMigrationSource,
  type migrationEntryState,
  type MigrationContext,
  type MigrationDraft,
  type MigrationSource
} from '@/popup/pages/transactions/quantum-safe/utils/quantum-safe-migration'

export function readQuantumSafeRoute(
  params: URLSearchParams,
  state: unknown
): {
  readonly source: MigrationSource | null
  readonly origin: { pathname: string; search: string } | undefined
  readonly unshield:
    | {
        readonly draft: MigrationDraft
        readonly context: MigrationContext
      }
    | undefined
} {
  const entry = state as ReturnType<typeof migrationEntryState> | null
  return {
    source: readMigrationSource(params),
    origin: entry?.backgroundLocation,
    unshield: entry?.unshield
  }
}
