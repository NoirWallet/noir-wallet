/**
 * History steps after a NEAR enable is saved.
 * A non-guide Networks page has nothing left to save, so it is skipped.
 */
export function nearEnableFinishHistorySteps(input: {
  readonly previousPath: string | undefined
  readonly earlierPath: string | undefined
}): 1 | 2 {
  if (!input.earlierPath) return 1
  const previous = splitHistoryPath(input.previousPath)
  if (previous?.pathname !== '/account-networks' || previous.guide === 'v1') return 1
  return 2
}

function splitHistoryPath(
  path: string | undefined
): { readonly pathname: string; readonly guide: string | null } | null {
  if (!path?.startsWith('/')) return null
  const withoutHash = path.split('#', 1)[0] ?? path
  const queryIndex = withoutHash.indexOf('?')
  const pathname = queryIndex === -1 ? withoutHash : withoutHash.slice(0, queryIndex)
  const search = queryIndex === -1 ? '' : withoutHash.slice(queryIndex + 1)
  return { pathname, guide: new URLSearchParams(search).get('guide') }
}
