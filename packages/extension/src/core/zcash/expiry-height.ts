import { DEFAULT_EXPIRY_DELTA_BLOCKS } from '@/config/fee'

/** Chain tip plus the ZIP-317 expiry delta, or undefined when the tip is unavailable. */
export async function computeExpiryHeight(
  getTip: () => Promise<number>
): Promise<number | undefined> {
  try {
    return (await getTip()) + DEFAULT_EXPIRY_DELTA_BLOCKS
  } catch {
    return undefined
  }
}
