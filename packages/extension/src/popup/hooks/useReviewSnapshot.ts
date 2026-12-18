import { useState } from 'react'

export function useReviewSnapshot<Value>(scope: string | null, value: Value): Value {
  const [snapshot, setSnapshot] = useState<{ scope: string; value: Value } | null>(null)
  if (scope === null) {
    if (snapshot) setSnapshot(null)
    return value
  }
  if (snapshot?.scope === scope) return snapshot.value
  setSnapshot({ scope, value })
  return value
}
