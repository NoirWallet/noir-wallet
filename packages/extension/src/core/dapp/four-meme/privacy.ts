function textOf(value: unknown): string {
  try {
    return JSON.stringify(value).toLowerCase()
  } catch {
    return ''
  }
}

/** Privacy Mode requires a confidential Omni Trade route. Public bridges are rejected. */
export function assertFourMemePrivacyRoute(quote: {
  readonly router: string
  readonly routeRaw: unknown
  readonly raw: unknown
}): void {
  const router = quote.router.toLowerCase()
  const blob = `${router} ${textOf(quote.routeRaw)} ${textOf(quote.raw)}`
  const confidential =
    blob.includes('confidential') || blob.includes('privacy') || blob.includes('omnitrade')
  if (!confidential || router.length === 0) {
    throw new Error('Privacy Mode is unavailable for this quote.')
  }
  if (blob.includes('omnibridge') && !blob.includes('confidential') && !blob.includes('privacy')) {
    throw new Error('Privacy Mode is unavailable for this quote.')
  }
}
