export type ChainMountBoundary = 'shield' | 'swap' | 'session'
export type ChainMonitorPhase = 'startup' | 'reload'

interface ChainMonitor {
  init(): Promise<unknown>
  handleAlarm(): Promise<unknown>
}

export interface ChainLifecycle<Context, PreparationContext, Binding> {
  readonly prepare?: (context: PreparationContext) => Promise<void>
  readonly dispose?: () => void
  readonly reload?: (context: Context, cancel: boolean) => Promise<void>
  readonly resume?: () => void
  readonly cancelWork?: () => void
  readonly monitor?: {
    readonly phase: ChainMonitorPhase
    readonly fastRecheck?: boolean
    readonly alarm: string
    readonly current: () => ChainMonitor | null
    readonly onError: (error: unknown) => void
    readonly configure?: (context: Context) => void
  }
  readonly mountBefore?: ChainMountBoundary
  readonly bindAfterTasks?: boolean
  readonly mount?: (context: Context) => void | (() => Binding | undefined)
}
