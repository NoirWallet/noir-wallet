import { useEffect, useState } from 'react'

const SLOW_REQUEST_MS = 5_000

/** True once `pending` has lasted so long that a spinner alone no longer explains the wait. */
export function useSlowRequest(pending: boolean): boolean {
  const [slow, setSlow] = useState(false)

  useEffect(() => {
    if (!pending) return
    const timer = setTimeout(() => setSlow(true), SLOW_REQUEST_MS)
    return () => {
      clearTimeout(timer)
      setSlow(false)
    }
  }, [pending])

  return pending && slow
}
