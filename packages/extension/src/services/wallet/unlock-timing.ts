import { createDebugRequestId, logDebugDuration, logDebugTiming } from '@/lib/logger'

let pendingHome: (() => void) | undefined

export function startUnlockTiming() {
  if (!__DEBUG_LOGS__) return
  pendingHome = undefined
  const id = createDebugRequestId('unlock')
  const start = performance.now()
  let previous = start
  const mark = (stage: string) => {
    const now = performance.now()
    logDebugDuration(id, stage, now - previous)
    previous = now
  }
  mark('submit')
  return {
    id,
    mark,
    navigateHome() {
      mark('resolve-home')
      pendingHome = () => {
        mark('home-mount')
        logDebugTiming(id, 'submit-to-home', start)
      }
    }
  }
}

export type UnlockTiming = ReturnType<typeof startUnlockTiming>

export function finishUnlockTiming() {
  pendingHome?.()
  pendingHome = undefined
}
