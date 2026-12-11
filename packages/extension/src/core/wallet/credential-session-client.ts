import { request } from '@/lib/runtime-request'
import { isRuntimeReply } from '@/background/runtime/response'

export async function hasAttestedCredentialSession(): Promise<boolean> {
  const response: unknown = await request({ type: 'wallet/state' })
  return (
    isRuntimeReply(response) &&
    response.ok &&
    typeof response.result === 'object' &&
    response.result !== null &&
    !Array.isArray(response.result) &&
    (response.result as { active?: unknown }).active === true
  )
}
