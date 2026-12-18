/** Cloudflare Turnstile: whether the token from the feedback form's widget is genuine. */

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'

/** Throws when Turnstile can't be reached, so the letter is refused as "try again", not as a bot. */
export async function verifyTurnstile(
  secret: string,
  token: string,
  ip: string,
  fetcher: typeof fetch = fetch
): Promise<boolean> {
  const body = new FormData()
  body.append('secret', secret)
  body.append('response', token)
  if (ip) body.append('remoteip', ip)
  const response = await fetcher(SITEVERIFY_URL, {
    method: 'POST',
    body,
    signal: AbortSignal.timeout(5_000)
  })
  if (!response.ok) throw new Error(`Turnstile answered ${response.status}`)
  const result: unknown = await response.json()
  return (
    typeof result === 'object' && result !== null && 'success' in result && result.success === true
  )
}
