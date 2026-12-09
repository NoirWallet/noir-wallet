import { useEffect, useState } from 'react'

export function useHardwareSigningRequestRead<Request>(
  read: () => Promise<Request | null>,
  onLoaded: (request: Request | null) => void
) {
  const [attempt, setAttempt] = useState(0)
  const [readFailed, setReadFailed] = useState(false)

  useEffect(() => {
    let active = true
    void Promise.resolve().then(async () => {
      if (!active) return
      let request: Request | null
      try {
        request = await read()
      } catch {
        if (active) setReadFailed(true)
        return
      }
      if (active) onLoaded(request)
    })
    return () => {
      active = false
    }
  }, [attempt, onLoaded, read])

  const retryRead = () => {
    setReadFailed(false)
    setAttempt(current => current + 1)
  }

  return { readFailed, retryRead }
}
